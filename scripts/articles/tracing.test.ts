/** @jest-environment node */
import { Client as LsClient } from "langsmith";
import { traceable } from "langsmith/traceable";
import { wrapOpenAI } from "langsmith/wrappers";
import type OpenAI from "openai";
import { isBudgetError } from "./sync";
import { isTracingOn, startTracing, type TracingDeps } from "./tracing";

// Nothing here touches the network or the OpenAI API: the fake deps never call out, and the real wrapper test
// uses a LangSmith client with tracing turned off and an unroutable endpoint.

type Env = Record<string, string | undefined>;

const ON_ENV = { LANGSMITH_TRACING_V2: "true", LANGSMITH_API_KEY: "ls-key" };

/** A stand-in OpenAI object. Only identity matters here, so it is a plain object. */
function fakeOpenAI() {
  return { responses: { create: jest.fn() }, tag: "original" } as unknown as OpenAI & { tag: string };
}

/** A fake LangSmith client with a controllable flush. */
function fakeClient(flush: () => Promise<void> = async () => {}) {
  return { awaitPendingTraceBatches: jest.fn(flush) } as unknown as LsClient & {
    awaitPendingTraceBatches: jest.Mock;
  };
}

/** Fake deps: traceable returns a function that just calls the run, so return values pass through. */
function fakeDeps(client = fakeClient()) {
  const wrapped = { tag: "wrapped" } as unknown as OpenAI;
  const deps = {
    makeClient: jest.fn(() => client),
    wrapOpenAI: jest.fn((_openai: OpenAI, _opts: unknown) => wrapped) as unknown as jest.Mock & TracingDeps["wrapOpenAI"],
    traceable: jest.fn((fn: (...args: unknown[]) => unknown) => (...args: unknown[]) => fn(...args)) as unknown as jest.Mock &
      TracingDeps["traceable"],
  };
  return { deps: deps as unknown as Partial<TracingDeps>, raw: deps, client, wrapped };
}

describe("isTracingOn", () => {
  it.each([
    ["true", "ls-key"],
    ["TRUE", "ls-key"],
    [" True ", "ls-key"],
  ])("is on for LANGSMITH_TRACING_V2=%j with a key", (flag, key) => {
    expect(isTracingOn({ LANGSMITH_TRACING_V2: flag, LANGSMITH_API_KEY: key })).toBe(true);
  });

  it.each<[string, Env]>([
    ["the flag is false", { LANGSMITH_TRACING_V2: "false", LANGSMITH_API_KEY: "ls-key" }],
    ["the flag is 1", { LANGSMITH_TRACING_V2: "1", LANGSMITH_API_KEY: "ls-key" }],
    ["the flag is unset", { LANGSMITH_API_KEY: "ls-key" }],
    ["the key is empty", { LANGSMITH_TRACING_V2: "true", LANGSMITH_API_KEY: "" }],
    ["the key is whitespace", { LANGSMITH_TRACING_V2: "true", LANGSMITH_API_KEY: "   " }],
    ["the key is unset", { LANGSMITH_TRACING_V2: "true" }],
  ])("is off when %s", (_label, env) => {
    expect(isTracingOn(env)).toBe(false);
  });
});

describe("startTracing: tracing off", () => {
  it("returns the same openai object and never calls the deps", () => {
    const openai = fakeOpenAI();
    const { deps, raw } = fakeDeps();

    const t = startTracing(openai, { practice: false, env: {}, deps });

    expect(t.openai).toBe(openai);
    expect(raw.makeClient).not.toHaveBeenCalled();
    expect(raw.wrapOpenAI).not.toHaveBeenCalled();
    expect(raw.traceable).not.toHaveBeenCalled();
  });

  it("runs around as a plain call and passes the value through", async () => {
    const t = startTracing(fakeOpenAI(), { practice: false, env: {}, deps: fakeDeps().deps });

    await expect(t.around("my-slug", async () => 42)).resolves.toBe(42);
  });

  it("resolves flush immediately", async () => {
    const t = startTracing(fakeOpenAI(), { practice: false, env: {}, deps: fakeDeps().deps });

    await expect(t.flush()).resolves.toBeUndefined();
  });
});

describe("startTracing: tracing on", () => {
  it("wraps the original openai once, with the client and LANGSMITH_PROJECT", () => {
    const openai = fakeOpenAI();
    const { deps, raw, client, wrapped } = fakeDeps();

    const t = startTracing(openai, {
      practice: false,
      env: { ...ON_ENV, LANGSMITH_PROJECT: "personal-website" },
      deps,
    });

    expect(raw.makeClient).toHaveBeenCalledTimes(1);
    expect(raw.wrapOpenAI).toHaveBeenCalledTimes(1);
    expect(raw.wrapOpenAI.mock.calls[0][0]).toBe(openai);
    expect(raw.wrapOpenAI.mock.calls[0][1]).toEqual({ client, project_name: "personal-website" });
    expect(t.openai).toBe(wrapped);
  });

  it("omits project_name when LANGSMITH_PROJECT is unset", () => {
    const { deps, raw } = fakeDeps();

    startTracing(fakeOpenAI(), { practice: false, env: { ...ON_ENV }, deps });

    expect(raw.wrapOpenAI.mock.calls[0][1]).not.toHaveProperty("project_name");
  });

  it("around calls traceable with the slug name, tags and sync metadata", async () => {
    const { deps, raw, client } = fakeDeps();
    const t = startTracing(fakeOpenAI(), { practice: false, env: { ...ON_ENV, LANGSMITH_PROJECT: "personal-website" }, deps });
    const run = jest.fn(async () => "value");

    await t.around("my-slug", run);

    expect(raw.traceable).toHaveBeenCalledTimes(1);
    expect(raw.traceable.mock.calls[0][0]).toBe(run);
    expect(raw.traceable.mock.calls[0][1]).toEqual({
      name: "articles-sync · my-slug",
      tags: ["articles-sync"],
      metadata: { run: "sync" },
      client,
      project_name: "personal-website",
    });
  });

  it("around uses metadata run: practice on a practice run", async () => {
    const { deps, raw } = fakeDeps();
    const t = startTracing(fakeOpenAI(), { practice: true, env: { ...ON_ENV }, deps });

    await t.around("my-slug", async () => 1);

    expect(raw.traceable.mock.calls[0][1]).toMatchObject({ metadata: { run: "practice" } });
  });

  it("around returns the run's value", async () => {
    const t = startTracing(fakeOpenAI(), { practice: false, env: { ...ON_ENV }, deps: fakeDeps().deps });

    await expect(t.around("my-slug", async () => ({ ok: true }))).resolves.toEqual({ ok: true });
  });

  it("around rejects with the same error when run rejects", async () => {
    const t = startTracing(fakeOpenAI(), { practice: false, env: { ...ON_ENV }, deps: fakeDeps().deps });
    const err = new Error("drafting failed");

    await expect(t.around("my-slug", async () => Promise.reject(err))).rejects.toBe(err);
  });
});

describe("startTracing: flush", () => {
  it("awaits awaitPendingTraceBatches and does not log on success", async () => {
    const client = fakeClient();
    const log = jest.fn();
    const t = startTracing(fakeOpenAI(), { practice: false, env: { ...ON_ENV }, deps: fakeDeps(client).deps, log });

    await t.flush();

    expect(client.awaitPendingTraceBatches).toHaveBeenCalledTimes(1);
    expect(log).not.toHaveBeenCalled();
  });

  it("resolves and logs once when awaitPendingTraceBatches rejects", async () => {
    const client = fakeClient(async () => {
      throw new Error("network down");
    });
    const log = jest.fn();
    const t = startTracing(fakeOpenAI(), { practice: false, env: { ...ON_ENV }, deps: fakeDeps(client).deps, log });

    await expect(t.flush()).resolves.toBeUndefined();

    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatch(/^tracing: /);
    expect(log.mock.calls[0][0]).toContain("network down");
  });

  it("gives up after flushTimeoutMs and logs once when the flush never settles", async () => {
    jest.useFakeTimers();
    try {
      const client = fakeClient(() => new Promise<void>(() => {}));
      const log = jest.fn();
      const t = startTracing(fakeOpenAI(), {
        practice: false,
        env: { ...ON_ENV },
        deps: fakeDeps(client).deps,
        log,
        flushTimeoutMs: 50,
      });

      const flushed = t.flush();
      await jest.advanceTimersByTimeAsync(50);

      await expect(flushed).resolves.toBeUndefined();
      expect(log).toHaveBeenCalledTimes(1);
      expect(log.mock.calls[0][0]).toMatch(/^tracing: /);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("startTracing: setup errors", () => {
  it("logs and falls back to the off behaviour when wrapOpenAI throws", async () => {
    const openai = fakeOpenAI();
    const log = jest.fn();
    const deps = fakeDeps();
    deps.raw.wrapOpenAI.mockImplementation(() => {
      throw new Error("bad wrap");
    });

    const t = startTracing(openai, { practice: false, env: { ...ON_ENV }, deps: deps.deps, log });

    expect(t.openai).toBe(openai);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toBe("tracing: bad wrap");
    await expect(t.around("my-slug", async () => 7)).resolves.toBe(7);
    await expect(t.flush()).resolves.toBeUndefined();
  });

  it("logs and falls back to the off behaviour when makeClient throws", () => {
    const openai = fakeOpenAI();
    const log = jest.fn();
    const deps = fakeDeps();
    deps.raw.makeClient.mockImplementation(() => {
      throw new Error("no client");
    });

    let t: ReturnType<typeof startTracing> | undefined;
    expect(() => {
      t = startTracing(openai, { practice: false, env: { ...ON_ENV }, deps: deps.deps, log });
    }).not.toThrow();

    expect(t!.openai).toBe(openai);
    expect(log).toHaveBeenCalledWith("tracing: no client");
    expect(deps.raw.wrapOpenAI).not.toHaveBeenCalled();
  });
});

describe("startTracing with the real langsmith wrapper", () => {
  const SAVED = { LANGSMITH_TRACING: process.env.LANGSMITH_TRACING, LANGSMITH_TRACING_V2: process.env.LANGSMITH_TRACING_V2 };

  beforeAll(() => {
    process.env.LANGSMITH_TRACING = "false";
    process.env.LANGSMITH_TRACING_V2 = "false";
  });

  afterAll(() => {
    for (const [k, v] of Object.entries(SAVED)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  /** A stub shaped like the OpenAI SDK: the calls the wrapper touches. Each rejects with the given error. */
  function stubOpenAI(err: Error) {
    const reject = async () => {
      throw err;
    };
    return {
      responses: { create: reject, parse: reject, stream: reject },
      chat: { completions: { create: reject, parse: reject } },
      completions: { create: reject },
    } as unknown as OpenAI;
  }

  /** A LangSmith client that cannot reach the network: no auto-batching, an unroutable endpoint. */
  function offlineClient() {
    return new LsClient({ apiKey: "test", apiUrl: "http://127.0.0.1:9", autoBatchTracing: false });
  }

  it("keeps the 429 insufficient_quota error so isBudgetError still recognises it", async () => {
    const original = Object.assign(new Error("429 insufficient_quota"), { status: 429, code: "insufficient_quota" });
    const wrapped = wrapOpenAI(stubOpenAI(original), { client: offlineClient(), tracingEnabled: false });

    const err = await wrapped.responses.create({} as never).then(
      () => undefined,
      (e: unknown) => e,
    );

    expect(err).toBe(original);
    expect(isBudgetError(err)).toBe(true);
  });

  it("keeps a non-budget error a non-budget error", async () => {
    const original = Object.assign(new Error("429 rate limited"), { status: 429, code: "rate_limit_exceeded" });
    const wrapped = wrapOpenAI(stubOpenAI(original), { client: offlineClient(), tracingEnabled: false });

    const err = await wrapped.responses.create({} as never).then(
      () => undefined,
      (e: unknown) => e,
    );

    expect(err).toBe(original);
    expect(isBudgetError(err)).toBe(false);
  });
});
