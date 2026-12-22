import { randomUUID } from "node:crypto";
import { readFileSync } from "fs";
import { join } from "path";
import OpenAI from "openai";
import { Client as LangSmithClient } from "langsmith";
import { after } from "next/server";
import { Task, TaskArtifactUpdateEvent, TaskStatusUpdateEvent } from "@a2a-js/sdk";
import { AgentEvent, type AgentExecutor, type ExecutionEventBus, type RequestContext } from "@a2a-js/sdk/server";
import { A2A_JEV_BUDGET, budgetedPick, budgetedSearch, type JevBudget } from "@/lib/a2a-limits";
import { createTextBatcher, routeMessage, sourcesBlock } from "@/lib/a2a-message";
import { renderConversationContext } from "@/lib/citation-ledger";
import { copilotStream, type InputMessage, type LoopObserver, type LoopStats } from "@/lib/copilot-loop";
import { A2A_CHANNEL_RULES, A2A_NO_SEARCH_RULES, buildA2APrompt } from "@/lib/copilot-prompt";
import { createCopilotTools } from "@/lib/copilot-tools";
import { ChatTrace } from "@/lib/copilot-tracing";
import { fitBriefToText } from "@/lib/fit-brief";
import { fitBriefWithUrls, runFitBrief } from "@/lib/fit-run";

// ---------------------------------------------------------------------------
// The A2A agent: turns one message into a task that moves through states.
//
// `ask` runs the same tool loop as the drawer (copilotStream, same model, same
// rounds), with the A2A variant of the prompt and only the reading tools. Each
// tool step goes out as a status update while it works; the answer goes out as
// one artifact, written as it streams. `fit_brief` is the recruiter card's one
// structured call. Every failure is generic: nothing from upstream, the
// question, a job description or an answer is ever put in an event or a log.
// ---------------------------------------------------------------------------

/** The route puts an AbortSignal in the call context's state under this key; it aborts when the caller leaves. */
export const ABORT_STATE_KEY = "a2a-abort";

const ATTEMPT_TIMEOUT_MS = 45_000;
/** The trace upload happens after the reply has closed; this is how long it may hold the function open. */
const TRACE_UPLOAD_TIMEOUT_MS = 5_000;
const MAX_OUTPUT_CHARS = 6_000;
const READING_TOOLS = new Set(["search_writing", "read_writing"]);

const FAILED_GENERIC = "Something went wrong on my side. Try again in a moment.";
const FAILED_TIMEOUT = "That took too long. Try again in a moment.";
const FAILED_NO_BRIEF = "I couldn't put a brief together for that one.";
const FIT_WORKING = "Reading the job description against my record";

/** What the executor needs from the outside; tests replace all of it. */
export type A2ATrace = {
  observer(): LoopObserver;
  finish(outputs: Record<string, unknown>, error?: string): Promise<void>;
};

export type ExecutorDeps = {
  openai(): OpenAI;
  stream: typeof copilotStream;
  fit: typeof runFitBrief;
  startTrace(input: InputMessage[], client: string): Promise<A2ATrace | null>;
  budget: JevBudget;
  now(): number;
};

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

/** Only the A2A key, never OPENAI_API_KEY: this agent spends from its own capped OpenAI project. */
function defaultOpenAI(): OpenAI {
  const apiKey = process.env.A2A_OPENAI_API_KEY;
  if (!apiKey) throw new Error("A2A_OPENAI_API_KEY is not set");
  return new OpenAI({ apiKey });
}

let promptCache: string | null = null;

function a2aPrompt(): string {
  if (promptCache && process.env.NODE_ENV === "production") return promptCache;
  const template = readFileSync(join(process.cwd(), "prompts", "copilot-system-prompt.md"), "utf-8");
  promptCache = buildA2APrompt(template);
  return promptCache;
}

// Same switch as /api/chat (COPILOT_TRACING_ENABLED, default on once a LangSmith key exists).
function tracingEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const flag = (env.COPILOT_TRACING_ENABLED ?? "true").trim().toLowerCase();
  if (["false", "0", "no", "off"].includes(flag)) return false;
  return Boolean(env.LANGSMITH_API_KEY || env.LANGCHAIN_API_KEY);
}

let langSmith: LangSmithClient | null = null;

/** `ask` is traced in full, like the drawer, and tagged as the A2A channel with the key's name. fit_brief never is. */
async function defaultStartTrace(input: InputMessage[], client: string): Promise<A2ATrace | null> {
  if (!tracingEnabled()) return null;
  langSmith ??= new LangSmithClient({ manualFlushMode: true });
  const ls = langSmith;
  const trace = await ChatTrace.start(ls, input, { name: "a2a-ask", metadata: { channel: "a2a", client } });
  if (!trace) return null;
  return {
    observer: () => trace.observer(),
    finish: async (outputs, error) => {
      await trace.finish(outputs, error);
      await ls.flush();
    },
  };
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

type Run = { controller: AbortController; reason: "cancel" | "disconnect" | null };

/** The tasks running on this instance, so CancelTask can reach one. */
const running = new Map<string, Run>();

type Ids = { taskId: string; contextId: string };

const stateName = (state: "SUBMITTED" | "WORKING" | "COMPLETED" | "FAILED" | "CANCELED") => `TASK_STATE_${state}` as const;

function statusEvent(ids: Ids, state: Parameters<typeof stateName>[0], text?: string) {
  return AgentEvent.statusUpdate(
    TaskStatusUpdateEvent.fromJSON({
      ...ids,
      status: {
        state: stateName(state),
        timestamp: new Date().toISOString(),
        ...(text !== undefined && {
          message: { messageId: randomUUID(), ...ids, role: "ROLE_AGENT", parts: [{ text }] },
        }),
      },
    })
  );
}

function artifactEvent(
  ids: Ids,
  artifact: { id: string; parts: ({ text: string } | { data: unknown })[] },
  flags: { append: boolean; lastChunk: boolean }
) {
  return AgentEvent.artifactUpdate(
    TaskArtifactUpdateEvent.fromJSON({
      ...ids,
      artifact: { artifactId: artifact.id, name: artifact.id, parts: artifact.parts },
      ...flags,
    })
  );
}

// ---------------------------------------------------------------------------
// The executor
// ---------------------------------------------------------------------------

type Outcome = "completed" | "failed" | "canceled";

export function createA2AExecutor(overrides: Partial<ExecutorDeps> = {}): AgentExecutor {
  const deps: ExecutorDeps = {
    openai: defaultOpenAI,
    stream: copilotStream,
    fit: runFitBrief,
    startTrace: defaultStartTrace,
    budget: A2A_JEV_BUDGET,
    now: Date.now,
    ...overrides,
  };

  async function execute(requestContext: RequestContext, bus: ExecutionEventBus): Promise<void> {
    const ids: Ids = { taskId: requestContext.taskId, contextId: requestContext.contextId };
    const client = requestContext.context.user?.userName ?? "unknown";
    const startedAt = deps.now();
    const routed = routeMessage(requestContext.userMessage);
    const skill = "error" in routed ? "none" : routed.skill;

    const run: Run = { controller: new AbortController(), reason: null };
    running.set(ids.taskId, run);
    const callerLeft = requestContext.context.state.get(ABORT_STATE_KEY) as AbortSignal | undefined;
    const onCallerLeft = () => {
      run.reason ??= "disconnect";
      run.controller.abort();
    };
    if (callerLeft?.aborted) onCallerLeft();
    else callerLeft?.addEventListener("abort", onCallerLeft, { once: true });

    const userLeft = () => run.controller.signal.aborted;

    // One attempt's own signal: aborted by the caller leaving, by CancelTask, or by its own timeout.
    const startAttempt = () => {
      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, ATTEMPT_TIMEOUT_MS);
      const follow = () => controller.abort();
      if (run.controller.signal.aborted) controller.abort();
      else run.controller.signal.addEventListener("abort", follow, { once: true });
      return {
        signal: controller.signal,
        stop: () => controller.abort(),
        timedOut: () => timedOut,
        clear: () => {
          clearTimeout(timer);
          run.controller.signal.removeEventListener("abort", follow);
        },
      };
    };

    let sentTerminal = false;
    let outcome: Outcome = "failed";
    let outputChars = 0;
    const stats: LoopStats = { rounds: 0, toolCalls: 0 };

    // One terminal status per task, whichever path gets there first.
    const finish = (state: "COMPLETED" | "FAILED" | "CANCELED", text?: string) => {
      if (sentTerminal) return;
      sentTerminal = true;
      outcome = state === "COMPLETED" ? "completed" : state === "FAILED" ? "failed" : "canceled";
      bus.publish(statusEvent(ids, state, text));
    };
    const fail = (text: string) => finish("FAILED", text);
    const stopped = () => finish("CANCELED");
    const publishStatus = (text: string) => {
      if (!sentTerminal) bus.publish(statusEvent(ids, "WORKING", text));
    };

    try {
      bus.publish(
        AgentEvent.task(
          Task.fromJSON({ id: ids.taskId, contextId: ids.contextId, status: { state: stateName("SUBMITTED") }, metadata: { skill } })
        )
      );
      bus.publish(statusEvent(ids, "WORKING"));

      if ("error" in routed) {
        fail(routed.error);
      } else if (routed.skill === "fit_brief") {
        await runFit(routed.jd);
      } else {
        await runAsk(routed.question);
      }
    } catch {
      // Anything unexpected is still a generic failure; the detail stays out of events and logs.
      if (userLeft()) stopped();
      else fail(FAILED_GENERIC);
    } finally {
      callerLeft?.removeEventListener("abort", onCallerLeft);
      // Only our own entry: a later run under the same task id keeps its own, so CancelTask can still reach it.
      if (running.get(ids.taskId) === run) running.delete(ids.taskId);
      console.log(
        JSON.stringify({
          event: "a2a_call",
          skill,
          client,
          ms: deps.now() - startedAt,
          status: outcome,
          ...(skill === "ask" && { rounds: stats.rounds, toolCalls: stats.toolCalls, outputChars }),
        })
      );
      bus.finished();
    }

    // -- fit_brief -----------------------------------------------------------
    async function runFit(jd: string): Promise<void> {
      const attempt = startAttempt();
      try {
        const openai = deps.openai();
        publishStatus(FIT_WORKING);
        const brief = await deps.fit(openai, jd, attempt.signal);
        if (userLeft()) return stopped();
        if (!brief) return fail(FAILED_NO_BRIEF);
        bus.publish(
          artifactEvent(ids, { id: "fit_brief", parts: [{ data: fitBriefWithUrls(brief) }] }, { append: false, lastChunk: true })
        );
        bus.publish(
          artifactEvent(ids, { id: "fit_brief_text", parts: [{ text: fitBriefToText(brief) }] }, { append: false, lastChunk: true })
        );
        finish("COMPLETED");
      } catch {
        if (userLeft()) stopped();
        else fail(attempt.timedOut() ? FAILED_TIMEOUT : FAILED_GENERIC);
      } finally {
        attempt.clear();
      }
    }

    // -- ask -----------------------------------------------------------------
    async function runAsk(question: string): Promise<void> {
      const openai = deps.openai();
      const searchable = deps.budget.remaining() > 0;
      const input: InputMessage[] = [
        { role: "system", content: a2aPrompt() },
        { role: "system", content: renderConversationContext([], new Date(deps.now())) },
        { role: "system", content: A2A_CHANNEL_RULES },
        ...(searchable ? [] : [{ role: "system" as const, content: A2A_NO_SEARCH_RULES }]),
        { role: "user", content: question },
      ];
      // Reading tools only, and none once A2A's day of searches and section picks is spent. No show_on_page, no show_card.
      const tools = searchable
        ? createCopilotTools({ search: budgetedSearch(deps.budget), pick: budgetedPick(deps.budget) }).filter((t) =>
            READING_TOOLS.has(t.definition.name)
          )
        : [];

      let trace: A2ATrace | null = null;
      try {
        trace = await deps.startTrace(input, client);
      } catch {
        trace = null; // tracing must never affect the reply
      }

      const sources = new Map<number, { n: number; title: string; url: string }>();
      let answer = "";
      let emitted = false;
      let appended = false;
      let capped = false;
      let traceError: string | undefined;

      const batcher = createTextBatcher((text) => {
        if (sentTerminal || userLeft()) return;
        bus.publish(artifactEvent(ids, { id: "answer", parts: [{ text }] }, { append: appended, lastChunk: false }));
        appended = true;
      });

      try {
        for (let attemptNo = 0; attemptNo < 2; attemptNo++) {
          const attempt = startAttempt();
          try {
            const chunks = deps.stream(openai, input, tools, attempt.signal, stats, trace?.observer());
            for await (const chunk of chunks) {
              if (userLeft() || attempt.signal.aborted) break;
              if (chunk.kind === "event") {
                const { event } = chunk;
                if (event.type === "step") {
                  emitted = true;
                  publishStatus(event.label);
                } else if (event.type === "thought") {
                  emitted = true;
                  publishStatus(event.text);
                } else if (event.type === "source") {
                  sources.set(event.n, { n: event.n, title: event.title, url: event.url });
                }
                continue;
              }
              const room = MAX_OUTPUT_CHARS - outputChars;
              const text = chunk.text.length > room ? chunk.text.slice(0, room) : chunk.text;
              if (text) {
                emitted = true;
                outputChars += text.length;
                answer += text;
                batcher.push(text);
              }
              if (outputChars >= MAX_OUTPUT_CHARS) {
                capped = true;
                break;
              }
            }
            if (capped) attempt.stop();
            if (userLeft()) {
              traceError = "caller left";
              return stopped();
            }
            if (!capped && attempt.timedOut()) {
              traceError = "timeout";
              return fail(FAILED_TIMEOUT);
            }
            break;
          } catch (err) {
            if (userLeft()) {
              traceError = "caller left";
              return stopped();
            }
            if (attempt.timedOut()) {
              traceError = "timeout";
              return fail(FAILED_TIMEOUT);
            }
            traceError = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
            // One retry, as /api/chat does, and only if the caller has seen nothing and OpenAI didn't refuse it.
            if (attemptNo === 0 && !emitted && !(err instanceof OpenAI.APIError)) continue;
            return fail(FAILED_GENERIC);
          } finally {
            attempt.clear();
          }
        }

        // The text still held back goes out with the sources, as the last chunk. An artifact must carry a part
        // (an update with none serialises without any), so an empty answer with no sources sends one empty part.
        const rest = batcher.end();
        const list = [...sources.values()];
        bus.publish(
          artifactEvent(
            ids,
            { id: "answer", parts: [{ text: rest + sourcesBlock(list) }] },
            { append: appended, lastChunk: true }
          )
        );
        finish("COMPLETED");
      } finally {
        batcher.end();
        if (trace) {
          const finishing = trace;
          const outputs = {
            answer,
            truncated: capped,
            sources: [...sources.values()],
            rounds: stats.rounds,
            toolCalls: stats.toolCalls,
          };
          // Bounded, as /api/chat's is, so a slow LangSmith can't keep the function open.
          const upload = (): Promise<void> => {
            let timer: ReturnType<typeof setTimeout> | undefined;
            const cap = new Promise<void>((resolve) => {
              timer = setTimeout(resolve, TRACE_UPLOAD_TIMEOUT_MS);
            });
            const run = (async () => {
              try {
                await finishing.finish(outputs, outcome === "completed" ? undefined : traceError ?? outcome);
              } catch {
                // tracing must never affect the reply
              }
            })();
            return Promise.race([run, cap]).finally(() => clearTimeout(timer));
          };
          // After the stream has closed, when the platform allows; otherwise on our own.
          try {
            after(upload);
          } catch {
            void upload();
          }
        }
      }
    }
  }

  async function cancelTask(taskId: string, bus: ExecutionEventBus): Promise<void> {
    const run = running.get(taskId);
    if (run) {
      // The running execute sees the abort, publishes the one CANCELED status and finishes the bus.
      run.reason ??= "cancel";
      run.controller.abort();
      return;
    }
    bus.publish(statusEvent({ taskId, contextId: "" }, "CANCELED"));
    bus.finished();
  }

  return { execute, cancelTask };
}
