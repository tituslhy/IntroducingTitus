/** @jest-environment node */

import OpenAI from "openai";
import { Message, TaskState, type Part, type Task } from "@a2a-js/sdk";
import {
  ServerCallContext,
  type AgentExecutionEvent,
  type ExecutionEventBus,
  type RequestContext,
} from "@a2a-js/sdk/server";
import type { TaskArtifactUpdateEvent } from "@a2a-js/sdk";
import type { copilotStream, CopilotChunk, LoopObserver, TraceSpan } from "@/lib/copilot-loop";
import type { CopilotEvent } from "@/lib/copilot-tools";
import { A2A_CHANNEL_RULES, A2A_NO_SEARCH_RULES } from "@/lib/copilot-prompt";
import { createJevBudget } from "@/lib/a2a-limits";
import { routeMessage, sourcesBlock } from "@/lib/a2a-message";
import { fitBriefToText, type FitBrief } from "@/lib/fit-brief";
import { fitBriefWithUrls, type runFitBrief } from "@/lib/fit-run";
import { ABORT_STATE_KEY, createA2AExecutor } from "@/lib/a2a-executor";

// after() only works inside a request. The default here throws, as it does outside one, so the executor's
// own fallback runs; the trace-upload tests replace it to capture the callback it is handed.
const mockAfter = jest.fn();
jest.mock("next/server", () => ({
  ...jest.requireActual("next/server"),
  after: (...args: unknown[]) => mockAfter(...args),
}));

// ---------------------------------------------------------------------------
// The A2A executor: routes a message to ask or fit_brief, streams the answer
// into the task's event bus, and keeps every failure generic. The model, the
// fit call and the trace are all injected, so nothing here reaches the network.
// ---------------------------------------------------------------------------

type Deps = NonNullable<Parameters<typeof createA2AExecutor>[0]>;
type StreamArgs = Parameters<typeof copilotStream>;
type Ev = AgentExecutionEvent;

const TASK_ID = "task-7f3a91";
const CONTEXT_ID = "ctx-c0ffee42";
const QUESTION = "ZEBRA-QUESTION how do guardrails work?";
const ANSWER_MARK = "QUOKKA-ANSWER";
const CLIENT = "titus-python";
const TIMEOUT_MS = 45_000;
const FAILED_GENERIC = "Something went wrong on my side. Try again in a moment.";
const TOO_LONG = "That took too long. Try again in a moment.";
const ASK_PARTS = [{ text: QUESTION }];
const JD = `JD-MARKER-9913 ${"Own production LLM systems end to end. ".repeat(8)}`.trim();
const JD_PARTS = [{ data: { jobDescription: JD } }];

const FAKE_OPENAI = {} as unknown as OpenAI;
const NOOP_SPAN: TraceSpan = { annotate() {}, step() {}, end() {}, fail() {} };

const BRIEF: FitBrief = {
  roleTitle: "Lead AI Engineer",
  company: "Acme",
  verdict: "I have built this before, at production scale.",
  requirements: [
    {
      requirement: "Production LLM systems",
      fit: "strong",
      evidence: "I built it at Illumina.",
      targets: ["role-illumina"],
    },
  ],
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeBus() {
  const events: Ev[] = [];
  let finishes = 0;
  const bus = {
    publish(event: Ev) {
      events.push(event);
    },
    finished() {
      finishes++;
    },
  };
  return { bus: bus as unknown as ExecutionEventBus, events, finishes: () => finishes };
}

function request(parts: unknown[]) {
  const controller = new AbortController();
  const context = new ServerCallContext({
    user: { isAuthenticated: true, userName: CLIENT },
    state: new Map([[ABORT_STATE_KEY, controller.signal]]),
  } as ConstructorParameters<typeof ServerCallContext>[0]);
  const userMessage = Message.fromJSON({ messageId: "m-1", role: "ROLE_USER", parts });
  const requestContext = {
    taskId: TASK_ID,
    contextId: CONTEXT_ID,
    userMessage,
    context,
  } as unknown as RequestContext;
  return { requestContext, controller };
}

function makeDeps(over: Partial<Deps> = {}): Deps {
  return {
    openai: () => FAKE_OPENAI,
    stream: jest.fn(() => emptyStream()),
    fit: jest.fn(async () => null),
    startTrace: jest.fn(async () => null),
    budget: createJevBudget(100, 60_000),
    now: () => Date.now(),
    ...over,
  };
}

function textOf(parts: Part[]): string {
  return parts.map((p) => (p.content?.$case === "text" ? p.content.value : "")).join("");
}

function dataOf(parts: Part[]): unknown {
  const part = parts[0];
  return part?.content?.$case === "data" ? part.content.value : undefined;
}

type Shown = { state: TaskState | undefined; text: string | null };

function statuses(events: Ev[]): Shown[] {
  return events.flatMap((e) =>
    e.kind === "statusUpdate"
      ? [{ state: e.data.status?.state, text: e.data.status?.message ? textOf(e.data.status?.message.parts) : null }]
      : []
  );
}

function terminal(events: Ev[]): Shown[] {
  const done = [TaskState.TASK_STATE_COMPLETED, TaskState.TASK_STATE_FAILED, TaskState.TASK_STATE_CANCELED];
  return statuses(events).filter((s) => s.state !== undefined && done.includes(s.state));
}

function artifactsNamed(events: Ev[], id: string): TaskArtifactUpdateEvent[] {
  return events.flatMap((e) => (e.kind === "artifactUpdate" && e.data.artifact?.artifactId === id ? [e.data] : []));
}

function answerChunks(events: Ev[]): TaskArtifactUpdateEvent[] {
  return artifactsNamed(events, "answer");
}

function answerText(events: Ev[]): string {
  return answerChunks(events)
    .map((c) => textOf(c.artifact?.parts ?? []))
    .join("");
}

const STATE_NAME = (state: TaskState | undefined) =>
  state === undefined ? "none" : TaskState[state].replace("TASK_STATE_", "");

/** A short, ordered description of each event: "task:SUBMITTED", "status:WORKING", "artifact:answer", ... */
function shape(events: Ev[]): string[] {
  return events.map((e) => {
    if (e.kind === "task") return `task:${STATE_NAME(e.data.status?.state)}`;
    if (e.kind === "statusUpdate") return `status:${STATE_NAME(e.data.status?.state)}`;
    if (e.kind === "artifactUpdate") return `artifact:${e.data.artifact?.artifactId}`;
    return e.kind;
  });
}

function everyPublished(events: Ev[]): string {
  return JSON.stringify(events);
}

async function until(pred: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 2000; i++) {
    if (pred()) return;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error(`timed out waiting for: ${label}`);
}

function abortOf(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const text = (t: string): CopilotChunk => ({ kind: "text", text: t });
const event = (e: CopilotEvent): CopilotChunk => ({ kind: "event", event: e });

async function* emptyStream(): AsyncGenerator<CopilotChunk> {
  yield* [];
}

/** Wraps a generator script as a stream mock that records its calls. */
function scripted(script: (args: StreamArgs) => AsyncGenerator<CopilotChunk>) {
  return jest.fn((...args: StreamArgs) => script(args));
}

async function* failing(err: unknown): AsyncGenerator<CopilotChunk> {
  if (err !== undefined) throw err;
  yield text("");
}

async function* streamThenFail(pieces: string[], err: unknown): AsyncGenerator<CopilotChunk> {
  for (const p of pieces) yield text(p);
  throw err;
}

/** Yields nothing until the signal aborts, then fails the way an aborted fetch does. */
async function* hangUntilAborted(args: StreamArgs): AsyncGenerator<CopilotChunk> {
  await abortOf(args[3]);
  if (args[3].aborted) throw new Error("aborted");
  yield text("never");
}

const PIECES = [0, 1, 2, 3, 4].map((i) => `p${i}-`.padEnd(60, "."));

/** The happy path: a search step, a thought, a source, the step's done line, then the answer in pieces. */
function happy(pieces: string[] = PIECES) {
  return async function* (args: StreamArgs): AsyncGenerator<CopilotChunk> {
    const stats = args[4];
    if (stats) {
      stats.rounds = 2;
      stats.toolCalls = 1;
    }
    yield event({ type: "step", id: "s1", tool: "search_writing", label: "Searching my writing for guardrails", done: false });
    yield event({ type: "thought", text: "Looking at guardrails" });
    yield event({ type: "source", n: 1, title: "Guardrails 101", url: "https://medium.com/x", relevance: 0.9, score: 3 });
    yield event({ type: "step", id: "s1", tool: "search_writing", label: "Searched my writing · read 1 article", done: true });
    for (const p of pieces) yield text(p);
  };
}

const SOURCES = sourcesBlock([{ n: 1, title: "Guardrails 101", url: "https://medium.com/x" }]);

// Silence and capture console output per test.
let logSpy: jest.SpyInstance;
let warnSpy: jest.SpyInstance;
let errorSpy: jest.SpyInstance;

beforeEach(() => {
  mockAfter.mockClear();
  mockAfter.mockImplementation(() => {
    throw new Error("`after` was called outside a request scope");
  });
  logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
  warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
  errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  delete process.env.A2A_OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
});

function allLogged(): string {
  return [logSpy, warnSpy, errorSpy]
    .flatMap((spy) => spy.mock.calls as unknown[][])
    .map((args) => args.map((a) => (typeof a === "string" ? a : JSON.stringify(a) ?? "")).join(" "))
    .join("\n");
}

function a2aCallLines(): Record<string, unknown>[] {
  return (logSpy.mock.calls as unknown[][]).flatMap(([first]) => {
    if (typeof first !== "string") return [];
    try {
      const parsed: unknown = JSON.parse(first);
      if (typeof parsed === "object" && parsed !== null && (parsed as { event?: unknown }).event === "a2a_call") {
        return [parsed as Record<string, unknown>];
      }
    } catch {
      // not a JSON log line
    }
    return [];
  });
}

// ---------------------------------------------------------------------------
// Shell: task envelope, routing rejections, and finishing once
// ---------------------------------------------------------------------------

describe("createA2AExecutor: task envelope", () => {
  it("opens with a SUBMITTED task for ask, then WORKING, and finishes once", async () => {
    const executor = createA2AExecutor(makeDeps({ stream: scripted(() => (async function* () { yield text("Hi."); })()) }));
    const sink = makeBus();
    const { requestContext } = request(ASK_PARTS);

    await executor.execute(requestContext, sink.bus);

    const [first, second] = sink.events;
    expect(first.kind).toBe("task");
    if (first.kind !== "task") throw new Error("first event must be a task");
    const task: Task = first.data;
    expect(task.status?.state).toBe(TaskState.TASK_STATE_SUBMITTED);
    expect(task.id).toBe(TASK_ID);
    expect(task.contextId).toBe(CONTEXT_ID);
    expect(task.metadata?.skill).toBe("ask");
    expect(second.kind).toBe("statusUpdate");
    if (second.kind !== "statusUpdate") throw new Error("second event must be a status update");
    expect(second.data.status?.state).toBe(TaskState.TASK_STATE_WORKING);
    expect(second.data.status?.message).toBeUndefined();
    expect(sink.finishes()).toBe(1);
  });

  it.each([
    ["empty parts", []],
    ["a 50-character job description", [{ data: { jobDescription: "j".repeat(50) } }]],
  ])("rejects %s with FAILED and calls no model, fit or trace", async (_label, parts) => {
    const stream = jest.fn(() => emptyStream());
    const fit = jest.fn(async () => BRIEF);
    const openai = jest.fn(() => FAKE_OPENAI);
    const startTrace = jest.fn(async () => null);
    const executor = createA2AExecutor({ stream, fit, openai, startTrace, budget: createJevBudget(1, 1000), now: () => 0 });
    const sink = makeBus();
    const { requestContext } = request(parts);

    await executor.execute(requestContext, sink.bus);

    const expected = routeMessage(Message.fromJSON({ messageId: "m-x", role: "ROLE_USER", parts }));
    if (!("error" in expected)) throw new Error("the message should have been rejected");
    expect(shape(sink.events).slice(0, 2)).toEqual(["task:SUBMITTED", "status:WORKING"]);
    const failed = terminal(sink.events);
    expect(failed).toEqual([{ state: TaskState.TASK_STATE_FAILED, text: expected.error }]);
    expect(stream).not.toHaveBeenCalled();
    expect(fit).not.toHaveBeenCalled();
    expect(openai).not.toHaveBeenCalled();
    expect(startTrace).not.toHaveBeenCalled();
    expect(sink.finishes()).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// ask
// ---------------------------------------------------------------------------

describe("ask: streaming the answer", () => {
  it("publishes step, thought and answer updates in order, then COMPLETED with Sources", async () => {
    const stream = scripted(happy());
    const sink = await runAsk(makeDeps({ stream }));

    const working = statuses(sink.events).filter((s) => s.state === TaskState.TASK_STATE_WORKING);
    expect(working.map((s) => s.text)).toEqual([
      null,
      "Searching my writing for guardrails",
      "Looking at guardrails",
      "Searched my writing · read 1 article",
    ]);

    const chunks = answerChunks(sink.events);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0].append).toBe(false);
    for (const later of chunks.slice(1)) expect(later.append).toBe(true);
    for (const chunk of chunks.slice(0, -1)) expect(chunk.lastChunk).toBe(false);
    const last = chunks[chunks.length - 1];
    expect(last.lastChunk).toBe(true);
    expect(textOf(last.artifact?.parts ?? []).endsWith(`\n\nSources\n[1] Guardrails 101 — https://medium.com/x`)).toBe(true);

    const streamed = PIECES.join("");
    expect(answerText(sink.events)).toBe(streamed + SOURCES);

    expect(terminal(sink.events)).toEqual([{ state: TaskState.TASK_STATE_COMPLETED, text: null }]);
    const lastArtifactIndex = sink.events.findIndex((e) => e.kind === "artifactUpdate" && e.data === last);
    const completedIndex = sink.events.findIndex((e) => e.kind === "statusUpdate" && e.data.status?.state === TaskState.TASK_STATE_COMPLETED);
    expect(lastArtifactIndex).toBeLessThan(completedIndex);
    expect(sink.events.slice(completedIndex + 1).map((e) => e.kind)).toEqual([]);
    expect(sink.finishes()).toBe(1);
  });

  it("batches tiny streamed pieces into a few answer updates, not one per piece", async () => {
    jest.useFakeTimers();
    const pieces = Array.from({ length: 100 }, () => "abcde");
    const stream = scripted(happy(pieces));
    const sink = await runAsk(makeDeps({ stream }));

    expect(answerChunks(sink.events).length).toBeLessThanOrEqual(4);
    expect(answerChunks(sink.events).length).toBeGreaterThanOrEqual(2);
    expect(answerText(sink.events)).toBe(pieces.join("") + SOURCES);
  });
});

async function runAsk(deps: Deps) {
  const executor = createA2AExecutor(deps);
  const sink = makeBus();
  const { requestContext } = request(ASK_PARTS);
  await executor.execute(requestContext, sink.bus);
  return sink;
}

/** Text pieces only, no source events: whatever is held back is the final chunk. */
async function* textPieces(pieces: string[]): AsyncGenerator<CopilotChunk> {
  for (const p of pieces) yield text(p);
}

/** Artifact events that carry no parts at all; the wire would drop their parts entirely. */
function artifactsWithNoParts(events: Ev[]): number {
  return events.filter((e) => e.kind === "artifactUpdate" && (e.data.artifact?.parts ?? []).length === 0).length;
}

describe("ask: the final answer chunk", () => {
  it("with no sources, the last answer chunk is lastChunk with at least one part, and the chunks add up to the whole answer", async () => {
    const sink = await runAsk(makeDeps({ stream: scripted(() => textPieces(PIECES)) }));

    const chunks = answerChunks(sink.events);
    const last = chunks[chunks.length - 1];
    expect(last.lastChunk).toBe(true);
    expect((last.artifact?.parts ?? []).length).toBeGreaterThanOrEqual(1);
    for (const chunk of chunks.slice(0, -1)) expect(chunk.lastChunk).toBe(false);
    expect(answerText(sink.events)).toBe(PIECES.join(""));
    expect(terminal(sink.events)).toEqual([{ state: TaskState.TASK_STATE_COMPLETED, text: null }]);
  });

  it("with sources, the last chunk is one part holding the held-back tail and the Sources block, and the chunks add up to answer plus Sources", async () => {
    const sink = await runAsk(makeDeps({ stream: scripted(happy()) }));

    const chunks = answerChunks(sink.events);
    const last = chunks[chunks.length - 1];
    expect(last.lastChunk).toBe(true);
    const lastParts = last.artifact?.parts ?? [];
    expect(lastParts).toHaveLength(1);
    // The tail under 200 characters is held back until end(), so it arrives in the final chunk, not alone.
    expect(textOf(lastParts).length).toBeGreaterThan(SOURCES.length);
    expect(textOf(lastParts).endsWith(SOURCES)).toBe(true);
    expect(answerText(sink.events)).toBe(PIECES.join("") + SOURCES);
  });

  it("when the stream yields no text and no sources, sends exactly one answer event with one empty text part, then COMPLETED", async () => {
    const sink = await runAsk(makeDeps({ stream: scripted(() => textPieces([])) }));

    const chunks = answerChunks(sink.events);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].lastChunk).toBe(true);
    expect(chunks[0].append).toBe(false);
    const parts = chunks[0].artifact?.parts ?? [];
    expect(parts).toHaveLength(1);
    expect(parts[0].content?.$case).toBe("text");
    expect(textOf(parts)).toBe("");
    expect(shape(sink.events).slice(-2)).toEqual(["artifact:answer", "status:COMPLETED"]);
    expect(terminal(sink.events)).toEqual([{ state: TaskState.TASK_STATE_COMPLETED, text: null }]);
  });

  it("never publishes an artifact event with zero parts, whatever the stream yields", async () => {
    const streams = [scripted(happy()), scripted(() => textPieces(PIECES)), scripted(() => textPieces([]))];
    for (const stream of streams) {
      const sink = await runAsk(makeDeps({ stream }));
      expect(artifactsWithNoParts(sink.events)).toBe(0);
      expect(answerChunks(sink.events).length).toBeGreaterThan(0);
    }
  });
});

describe("ask: what the model is given", () => {
  it("passes the A2A prompt, the date, channel rules and the question, with the search tools", async () => {
    const stream = scripted(happy());
    await runAsk(makeDeps({ stream }));

    const [args] = stream.mock.calls;
    const input = args[1];
    expect(input).toHaveLength(4);
    expect(input[0].role).toBe("system");
    expect(input[0].content).toContain("search_writing");
    expect(input[0].content).toContain("## Scope");
    expect(input[0].content).not.toContain("show_on_page");
    expect(input[0].content).not.toContain("show_card");
    expect(input[1].role).toBe("system");
    expect(input[1].content.startsWith("Today's date:")).toBe(true);
    expect(input[2]).toEqual({ role: "system", content: A2A_CHANNEL_RULES });
    expect(input[3]).toEqual({ role: "user", content: QUESTION });

    const names = args[2].map((t) => t.definition.name).sort();
    expect(names).toEqual(["read_writing", "search_writing"]);

    expect(args[3]).toBeInstanceOf(AbortSignal);
    expect(typeof args[4]).toBe("object");
  });

  it("withholds the reading tools and adds the no-search note once the Jev budget is spent", async () => {
    const budget = createJevBudget(1, 1000);
    expect(budget.take()).toBe(true);
    expect(budget.remaining()).toBe(0);

    const stream = scripted(happy());
    const sink = await runAsk(makeDeps({ stream, budget }));

    const [args] = stream.mock.calls;
    expect(args[2]).toEqual([]);
    expect(args[1]).toContainEqual({ role: "system", content: A2A_NO_SEARCH_RULES });
    expect(terminal(sink.events)).toEqual([{ state: TaskState.TASK_STATE_COMPLETED, text: null }]);
  });
});

describe("ask: output cap and stopping", () => {
  it("stops at 6,000 characters of answer, closes the stream, and still ends with Sources", async () => {
    let finallyRan = false;
    let streamSignal: AbortSignal | undefined;
    const stream = scripted(async function* (args: StreamArgs): AsyncGenerator<CopilotChunk> {
      streamSignal = args[3];
      try {
        yield event({ type: "source", n: 1, title: "Guardrails 101", url: "https://medium.com/x", relevance: 0.9, score: 3 });
        for (let i = 0; i < 80; i++) yield text("a".repeat(100));
      } finally {
        finallyRan = true;
      }
    });
    const sink = await runAsk(makeDeps({ stream }));

    const answer = answerText(sink.events);
    expect(answer).toBe("a".repeat(6000) + SOURCES);
    expect(finallyRan || streamSignal?.aborted === true).toBe(true);
    const chunks = answerChunks(sink.events);
    expect(textOf(chunks[chunks.length - 1].artifact?.parts ?? []).endsWith(SOURCES)).toBe(true);
    expect(terminal(sink.events)).toEqual([{ state: TaskState.TASK_STATE_COMPLETED, text: null }]);
  });
});

// ---------------------------------------------------------------------------
// Abort and cancel
// ---------------------------------------------------------------------------

describe("ask: abort and cancel", () => {
  it("cancels when the context's signal aborts while the stream awaits it", async () => {
    const stream = scripted(hangUntilAborted);
    const executor = createA2AExecutor(makeDeps({ stream }));
    const sink = makeBus();
    const { requestContext, controller } = request(ASK_PARTS);

    const run = executor.execute(requestContext, sink.bus);
    await until(() => stream.mock.calls.length > 0, "stream started");
    controller.abort();
    await run;

    expect(stream.mock.calls[0][3].aborted).toBe(true);
    expect(terminal(sink.events)).toEqual([{ state: TaskState.TASK_STATE_CANCELED, text: null }]);
    expect(sink.finishes()).toBe(1);
  });

  it("notices the abort when the stream keeps yielding and publishes nothing after CANCELED", async () => {
    const stream = scripted(async function* (args: StreamArgs): AsyncGenerator<CopilotChunk> {
      const signal = args[3];
      while (!signal.aborted) {
        yield text("keep going ");
        await sleep(1);
      }
    });
    const executor = createA2AExecutor(makeDeps({ stream }));
    const sink = makeBus();
    const { requestContext, controller } = request(ASK_PARTS);

    const run = executor.execute(requestContext, sink.bus);
    await until(() => answerChunks(sink.events).length > 0 || stream.mock.calls.length > 0, "stream started");
    await sleep(5);
    controller.abort();
    await run;

    expect(stream.mock.calls[0][3].aborted).toBe(true);
    expect(terminal(sink.events)).toEqual([{ state: TaskState.TASK_STATE_CANCELED, text: null }]);
    const canceledIndex = sink.events.findIndex((e) => e.kind === "statusUpdate" && e.data.status?.state === TaskState.TASK_STATE_CANCELED);
    const lastArtifactIndex = sink.events.reduce((acc, e, i) => (e.kind === "artifactUpdate" ? i : acc), -1);
    expect(lastArtifactIndex).toBeLessThan(canceledIndex);
    expect(sink.events.slice(canceledIndex + 1).map((e) => e.kind)).toEqual([]);
    expect(sink.finishes()).toBe(1);
  });

  it("cancelTask during a running execute ends CANCELED with exactly one terminal status", async () => {
    const stream = scripted(hangUntilAborted);
    const executor = createA2AExecutor(makeDeps({ stream }));
    const sink = makeBus();
    const { requestContext } = request(ASK_PARTS);

    const run = executor.execute(requestContext, sink.bus);
    await until(() => stream.mock.calls.length > 0, "stream started");
    await executor.cancelTask(TASK_ID, sink.bus);
    await run;

    expect(stream.mock.calls[0][3].aborted).toBe(true);
    expect(terminal(sink.events)).toEqual([{ state: TaskState.TASK_STATE_CANCELED, text: null }]);
    expect(sink.finishes()).toBe(1);
  });

  it("cancelTask for a task not running here publishes CANCELED for that id and finishes once", async () => {
    const executor = createA2AExecutor(makeDeps());
    const sink = makeBus();

    await executor.cancelTask("task-not-here", sink.bus);

    expect(sink.events).toHaveLength(1);
    const [only] = sink.events;
    expect(only.kind).toBe("statusUpdate");
    if (only.kind !== "statusUpdate") throw new Error("expected a status update");
    expect(only.data.taskId).toBe("task-not-here");
    expect(only.data.status?.state).toBe(TaskState.TASK_STATE_CANCELED);
    expect(sink.finishes()).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Errors and retries
// ---------------------------------------------------------------------------

describe("ask: errors and retries", () => {
  it("retries once when a plain error comes before anything was emitted, and asks for a new trace observer each time", async () => {
    const stream = scripted(function (args: StreamArgs) {
      return stream.mock.calls.length === 1 ? failing(new Error("upstream hiccup")) : happy()(args);
    });
    const observer: LoopObserver = { roundStart: () => NOOP_SPAN, toolStart: () => NOOP_SPAN };
    const trace = { observer: jest.fn(() => observer), finish: jest.fn(async () => {}) };
    const sink = await runAsk(makeDeps({ stream, startTrace: jest.fn(async () => trace) }));

    expect(stream).toHaveBeenCalledTimes(2);
    expect(trace.observer).toHaveBeenCalledTimes(2);
    expect(terminal(sink.events)).toEqual([{ state: TaskState.TASK_STATE_COMPLETED, text: null }]);
  });

  it("does not retry after text was streamed, and publishes the generic message", async () => {
    const stream = scripted(() => streamThenFail(["Partial answer before the failure."], new Error("secret upstream")));
    const sink = await runAsk(makeDeps({ stream }));

    expect(stream).toHaveBeenCalledTimes(1);
    expect(terminal(sink.events)).toEqual([{ state: TaskState.TASK_STATE_FAILED, text: FAILED_GENERIC }]);
    const failedIndex = sink.events.findIndex((e) => e.kind === "statusUpdate" && e.data.status?.state === TaskState.TASK_STATE_FAILED);
    expect(sink.events.slice(failedIndex + 1).map((e) => e.kind)).toEqual([]);
    expect(everyPublished(sink.events)).not.toContain("secret upstream");
    expect(sink.finishes()).toBe(1);
  });

  it("does not retry an OpenAI APIError before anything was emitted, and publishes the generic message", async () => {
    const apiError = new OpenAI.APIError(500, { message: "boom" }, "boom", new Headers());
    const stream = scripted(() => failing(apiError));
    const sink = await runAsk(makeDeps({ stream }));

    expect(stream).toHaveBeenCalledTimes(1);
    expect(terminal(sink.events)).toEqual([{ state: TaskState.TASK_STATE_FAILED, text: FAILED_GENERIC }]);
    expect(everyPublished(sink.events)).not.toContain("boom");
    expect(sink.finishes()).toBe(1);
  });

  it("fails with the generic message when the retry also fails, without leaking the raw error", async () => {
    const stream = scripted(() => failing(new Error("upstream down")));
    const sink = await runAsk(makeDeps({ stream }));

    expect(stream).toHaveBeenCalledTimes(2);
    expect(terminal(sink.events)).toEqual([{ state: TaskState.TASK_STATE_FAILED, text: FAILED_GENERIC }]);
    expect(everyPublished(sink.events)).not.toContain("upstream down");
    expect(sink.finishes()).toBe(1);
  });
});

describe("ask: timeout", () => {
  it("aborts after 45 seconds and ends FAILED (not CANCELED) with the timeout message", async () => {
    jest.useFakeTimers();
    const stream = scripted(hangUntilAborted);
    const executor = createA2AExecutor(makeDeps({ stream }));
    const sink = makeBus();
    const { requestContext } = request(ASK_PARTS);

    const run = executor.execute(requestContext, sink.bus);
    await jest.advanceTimersByTimeAsync(TIMEOUT_MS - 1);
    expect(stream.mock.calls[0][3].aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(10_000);
    await run;

    expect(stream.mock.calls[0][3].aborted).toBe(true);
    expect(terminal(sink.events)).toEqual([{ state: TaskState.TASK_STATE_FAILED, text: TOO_LONG }]);
    expect(sink.finishes()).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// fit_brief
// ---------------------------------------------------------------------------

describe("fit_brief", () => {
  it("publishes the brief as data and as text, in order, then COMPLETED", async () => {
    const fit = jest.fn<Promise<FitBrief | null>, Parameters<typeof runFitBrief>>(async () => BRIEF);
    const stream = jest.fn(() => emptyStream());
    const startTrace = jest.fn(async () => null);
    const executor = createA2AExecutor(makeDeps({ fit, stream, startTrace }));
    const sink = makeBus();
    const { requestContext } = request(JD_PARTS);

    await executor.execute(requestContext, sink.bus);

    expect(shape(sink.events)).toEqual([
      "task:SUBMITTED",
      "status:WORKING",
      "status:WORKING",
      "artifact:fit_brief",
      "artifact:fit_brief_text",
      "status:COMPLETED",
    ]);
    const [first, , reading] = sink.events;
    if (first.kind !== "task") throw new Error("first event must be a task");
    expect(first.data.metadata?.skill).toBe("fit_brief");
    if (reading.kind !== "statusUpdate") throw new Error("expected a status update");
    expect(textOf(reading.data.status?.message?.parts ?? [])).toBe("Reading the job description against my record");

    const [briefArtifact, textArtifact] = [artifactsNamed(sink.events, "fit_brief")[0], artifactsNamed(sink.events, "fit_brief_text")[0]];
    expect(briefArtifact.artifact?.parts ?? []).toHaveLength(1);
    expect(dataOf(briefArtifact.artifact?.parts ?? [])).toEqual(fitBriefWithUrls(BRIEF));
    expect(briefArtifact.lastChunk).toBe(true);
    expect(briefArtifact.append).toBe(false);
    const withUrls = dataOf(briefArtifact.artifact?.parts ?? []) as { requirements: { links: string[] }[] };
    expect(withUrls.requirements[0].links).toEqual(["https://introducing-titus.vercel.app/experience#role-illumina"]);

    expect(textArtifact.artifact?.parts ?? []).toHaveLength(1);
    expect(textOf(textArtifact.artifact?.parts ?? [])).toBe(fitBriefToText(BRIEF));
    expect(textArtifact.lastChunk).toBe(true);

    expect(fit).toHaveBeenCalledTimes(1);
    const [openai, jd, signal] = fit.mock.calls[0];
    expect(openai).toBe(FAKE_OPENAI);
    expect(jd).toBe(JD.trim());
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(startTrace).not.toHaveBeenCalled();
    expect(stream).not.toHaveBeenCalled();
    expect(sink.finishes()).toBe(1);
  });

  it("fails with the brief's own message when the fit call resolves null", async () => {
    const executor = createA2AExecutor(makeDeps({ fit: jest.fn(async () => null) }));
    const sink = makeBus();
    const { requestContext } = request(JD_PARTS);

    await executor.execute(requestContext, sink.bus);

    expect(terminal(sink.events)).toEqual([
      { state: TaskState.TASK_STATE_FAILED, text: "I couldn't put a brief together for that one." },
    ]);
    expect(sink.finishes()).toBe(1);
  });

  it("fails with the generic message when the fit call rejects, never publishing the raw error", async () => {
    const executor = createA2AExecutor(makeDeps({ fit: jest.fn(async () => Promise.reject(new Error("secret detail"))) }));
    const sink = makeBus();
    const { requestContext } = request(JD_PARTS);

    await executor.execute(requestContext, sink.bus);

    expect(terminal(sink.events)).toEqual([{ state: TaskState.TASK_STATE_FAILED, text: FAILED_GENERIC }]);
    expect(everyPublished(sink.events)).not.toContain("secret detail");
    expect(sink.finishes()).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Configuration and tracing
// ---------------------------------------------------------------------------

describe("configuration", () => {
  it("fails generically with no A2A key, and never builds a client from OPENAI_API_KEY", async () => {
    delete process.env.A2A_OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = "sk-site-key";
    const stream = jest.fn(() => emptyStream());
    const executor = createA2AExecutor({
      stream,
      startTrace: jest.fn(async () => null),
      budget: createJevBudget(1, 1000),
      now: () => 0,
    });
    const sink = makeBus();
    const { requestContext } = request(ASK_PARTS);

    await executor.execute(requestContext, sink.bus);

    expect(stream).not.toHaveBeenCalled();
    expect(terminal(sink.events)).toEqual([{ state: TaskState.TASK_STATE_FAILED, text: FAILED_GENERIC }]);
    expect(sink.finishes()).toBe(1);
  });
});

describe("tracing", () => {
  function traceFor(observer: LoopObserver) {
    return { observer: jest.fn(() => observer), finish: jest.fn(async () => {}) };
  }
  const observer: LoopObserver = { roundStart: () => NOOP_SPAN, toolStart: () => NOOP_SPAN };

  it("starts a trace with the input and client name, passes its observer, and finishes it with the answer", async () => {
    const stream = scripted(happy());
    const trace = traceFor(observer);
    const startTrace = jest.fn(async () => trace);
    const sink = await runAsk(makeDeps({ stream, startTrace }));

    const [args] = stream.mock.calls;
    expect(startTrace).toHaveBeenCalledWith(args[1], CLIENT);
    expect(args[5]).toBe(observer);
    expect(terminal(sink.events)).toEqual([{ state: TaskState.TASK_STATE_COMPLETED, text: null }]);

    await until(() => trace.finish.mock.calls.length > 0, "trace finished");
    const [outputs] = trace.finish.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(outputs).toEqual(
      expect.objectContaining({
        answer: PIECES.join(""),
        sources: expect.any(Array),
        rounds: 2,
        toolCalls: 1,
      })
    );
    expect(outputs.answer).not.toContain("Sources");
  });

  it("runs with no observer when the trace is null", async () => {
    const stream = scripted(happy());
    const sink = await runAsk(makeDeps({ stream, startTrace: jest.fn(async () => null) }));

    expect(stream.mock.calls[0][5]).toBeUndefined();
    expect(terminal(sink.events)).toEqual([{ state: TaskState.TASK_STATE_COMPLETED, text: null }]);
  });

  it("still completes the reply when starting the trace rejects", async () => {
    const stream = scripted(happy());
    const sink = await runAsk(
      makeDeps({
        stream,
        startTrace: jest.fn(async () => {
          throw new Error("langsmith down");
        }),
      })
    );

    expect(terminal(sink.events)).toEqual([{ state: TaskState.TASK_STATE_COMPLETED, text: null }]);
    expect(everyPublished(sink.events)).not.toContain("langsmith down");
  });
});

describe("tracing: the upload is bounded to 5 seconds", () => {
  const observer: LoopObserver = { roundStart: () => NOOP_SPAN, toolStart: () => NOOP_SPAN };

  /** The callback the executor handed to after(). It must be the only upload (no fallback ran). */
  function uploadCallback(): () => Promise<unknown> {
    expect(mockAfter).toHaveBeenCalledTimes(1);
    return mockAfter.mock.calls[0][0] as () => Promise<unknown>;
  }

  beforeEach(() => {
    // Inside a request scope after() accepts the callback and runs it later; the test runs it by hand.
    mockAfter.mockImplementation(() => undefined);
  });

  it("is still pending at 4,999 ms and resolved at 5,000 ms when trace.finish never resolves", async () => {
    jest.useFakeTimers();
    const trace = {
      observer: jest.fn(() => observer),
      finish: jest.fn(() => new Promise<void>(() => {})),
    };
    const sink = await runAsk(makeDeps({ stream: scripted(happy()), startTrace: jest.fn(async () => trace) }));
    expect(terminal(sink.events)).toEqual([{ state: TaskState.TASK_STATE_COMPLETED, text: null }]);

    let settled = false;
    const upload = uploadCallback()().then(() => {
      settled = true;
    });

    await jest.advanceTimersByTimeAsync(4_999);
    expect(settled).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    await upload;
    expect(trace.finish).toHaveBeenCalledTimes(1);
  });

  it("resolves without rejecting when trace.finish rejects", async () => {
    const trace = {
      observer: jest.fn(() => observer),
      finish: jest.fn(() => Promise.reject(new Error("langsmith down"))),
    };
    const sink = await runAsk(makeDeps({ stream: scripted(happy()), startTrace: jest.fn(async () => trace) }));
    expect(terminal(sink.events)).toEqual([{ state: TaskState.TASK_STATE_COMPLETED, text: null }]);

    await expect(uploadCallback()()).resolves.toBeUndefined();
    expect(trace.finish).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Logging: one line per call, nothing the visitor wrote
// ---------------------------------------------------------------------------

describe("logging", () => {
  const ANSWER_TEXT = `${ANSWER_MARK} guardrails are checks around the model.`;

  it("logs one a2a_call line for an ask, with no question, answer, task or context id in any log", async () => {
    const stream = scripted(happy([ANSWER_TEXT]));
    await runAsk(makeDeps({ stream }));

    const lines = a2aCallLines();
    expect(lines).toHaveLength(1);
    const [line] = lines;
    expect(line).toEqual(
      expect.objectContaining({
        event: "a2a_call",
        skill: "ask",
        client: CLIENT,
        ms: expect.any(Number),
        status: "completed",
        rounds: 2,
        toolCalls: 1,
        outputChars: expect.any(Number),
      })
    );

    const logged = allLogged();
    expect(logged).not.toContain(QUESTION);
    expect(logged).not.toContain(ANSWER_MARK);
    expect(logged).not.toContain(TASK_ID);
    expect(logged).not.toContain(CONTEXT_ID);
  });

  it("logs a fit_brief call without the job description", async () => {
    const executor = createA2AExecutor(makeDeps({ fit: jest.fn(async () => BRIEF) }));
    const sink = makeBus();
    const { requestContext } = request(JD_PARTS);

    await executor.execute(requestContext, sink.bus);

    const lines = a2aCallLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toEqual(expect.objectContaining({ skill: "fit_brief", status: "completed" }));
    expect(allLogged()).not.toContain("JD-MARKER-9913");
    expect(allLogged()).not.toContain(TASK_ID);
  });

  it("logs status failed for a failed run", async () => {
    const stream = scripted(() => failing(new Error("upstream down")));
    await runAsk(makeDeps({ stream }));

    expect(a2aCallLines()).toEqual([expect.objectContaining({ skill: "ask", status: "failed" })]);
  });

  it("logs status canceled for a cancelled run", async () => {
    const stream = scripted(hangUntilAborted);
    const executor = createA2AExecutor(makeDeps({ stream }));
    const sink = makeBus();
    const { requestContext } = request(ASK_PARTS);

    const run = executor.execute(requestContext, sink.bus);
    await until(() => stream.mock.calls.length > 0, "stream started");
    await executor.cancelTask(TASK_ID, sink.bus);
    await run;

    expect(a2aCallLines()).toEqual([expect.objectContaining({ skill: "ask", status: "canceled" })]);
  });
});

// ---------------------------------------------------------------------------
// Two runs under one task id
// ---------------------------------------------------------------------------

describe("cancelTask with two runs under one task id", () => {
  it("the first run finishing does not remove the second run's entry, so cancelTask still aborts the second", async () => {
    const stream = scripted(hangUntilAborted);
    const executor = createA2AExecutor(makeDeps({ stream }));
    const firstSink = makeBus();
    const secondSink = makeBus();
    const first = request(ASK_PARTS);
    const second = request(ASK_PARTS);

    const runFirst = executor.execute(first.requestContext, firstSink.bus);
    await until(() => stream.mock.calls.length === 1, "first stream started");
    const runSecond = executor.execute(second.requestContext, secondSink.bus);
    await until(() => stream.mock.calls.length === 2, "second stream started");

    // The first run ends on its own (its caller leaves). The second is still running under the same id.
    first.controller.abort();
    await runFirst;
    expect(terminal(firstSink.events)).toEqual([{ state: TaskState.TASK_STATE_CANCELED, text: null }]);
    expect(stream.mock.calls[0][3].aborted).toBe(true);
    expect(stream.mock.calls[1][3].aborted).toBe(false);
    expect(secondSink.finishes()).toBe(0);

    await executor.cancelTask(TASK_ID, secondSink.bus);
    await until(() => stream.mock.calls[1][3].aborted, "cancelTask aborted the second run");
    await runSecond;

    expect(terminal(secondSink.events)).toEqual([{ state: TaskState.TASK_STATE_CANCELED, text: null }]);
    expect(secondSink.finishes()).toBe(1);
  });
});
