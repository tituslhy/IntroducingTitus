/**
 * Optional LangSmith traces of the feed sync's OpenAI calls (note, section notes, theme), so I can see what
 * the model does with each article. Off unless LANGSMITH_TRACING_V2 is "true" and LANGSMITH_API_KEY is set;
 * traces go to the project named by LANGSMITH_PROJECT. Each article is one root run, "articles-sync · <slug>",
 * tagged articles-sync, with the three OpenAI calls under it.
 *
 * Tracing never changes what the sync does: a setup or flush failure logs one "tracing: …" line and carries on,
 * and the wrapped client rethrows the original OpenAI error (isBudgetError still reads its code).
 */
import { Client } from "langsmith";
import { traceable } from "langsmith/traceable";
import { wrapOpenAI } from "langsmith/wrappers";
import type OpenAI from "openai";

/** Just the variables read here, so tests can pass a small object. */
type Env = Record<string, string | undefined>;

/** The flush before exit waits at most this long. */
const FLUSH_TIMEOUT_MS = 10_000;

export function isTracingOn(env: Env = process.env): boolean {
  return env.LANGSMITH_TRACING_V2?.trim().toLowerCase() === "true" && Boolean(env.LANGSMITH_API_KEY?.trim());
}

export type TracingDeps = {
  makeClient: () => Client;
  wrapOpenAI: typeof wrapOpenAI;
  traceable: typeof traceable;
};

export type Tracing = {
  /** The client to call OpenAI with: the wrapped one when tracing is on, otherwise the one passed in, untouched. */
  openai: OpenAI;
  /** Runs one article's drafting as a single trace. */
  around<T>(slug: string, run: () => Promise<T>): Promise<T>;
  /** Sends pending traces; bounded, and never throws. */
  flush(): Promise<void>;
};

export type TracingOptions = {
  /** True for a --pretend-new run. */
  practice: boolean;
  env?: Env;
  deps?: Partial<TracingDeps>;
  log?: (message: string) => void;
  flushTimeoutMs?: number;
};

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function startTracing(openai: OpenAI, options: TracingOptions): Tracing {
  const { practice, env = process.env, log = () => {}, flushTimeoutMs = FLUSH_TIMEOUT_MS } = options;
  const plain: Tracing = { openai, around: (_slug, run) => run(), flush: async () => {} };
  if (!isTracingOn(env)) return plain;

  const deps: TracingDeps = { makeClient: () => new Client(), wrapOpenAI, traceable, ...options.deps };
  try {
    const client = deps.makeClient();
    const project_name = env.LANGSMITH_PROJECT?.trim() || undefined;
    const wrapped = deps.wrapOpenAI(openai, { client, ...(project_name && { project_name }) }) as unknown as OpenAI;

    return {
      openai: wrapped,
      around: (slug, run) => {
        let traced: () => Promise<Awaited<ReturnType<typeof run>>>;
        try {
          traced = deps.traceable(run, {
            name: `articles-sync · ${slug}`,
            tags: ["articles-sync"],
            metadata: { run: practice ? "practice" : "sync" },
            client,
            ...(project_name && { project_name }),
          }) as unknown as () => Promise<Awaited<ReturnType<typeof run>>>;
        } catch (err) {
          log(`tracing: ${message(err)}`);
          return run();
        }
        return traced();
      },
      flush: async () => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            client.awaitPendingTraceBatches(),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new Error(`flush took longer than ${flushTimeoutMs} ms`)), flushTimeoutMs);
            }),
          ]);
        } catch (err) {
          log(`tracing: ${message(err)}`);
        } finally {
          if (timer) clearTimeout(timer);
        }
      },
    };
  } catch (err) {
    log(`tracing: ${message(err)}`);
    return plain;
  }
}
