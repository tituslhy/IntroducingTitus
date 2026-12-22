/**
 * @jest-environment node
 */

// The executor is replaced. What is under test here is the route's own job: the key check, the body
// cap, the JSON-RPC envelope and method/version gates, the per-key limits, the SSE framing, the scope of
// tasks per key, and what gets logged. The fake runs whatever `mockScript` says and records every call.
jest.mock("@/lib/a2a-executor", () => ({
  ABORT_STATE_KEY: "a2a-abort",
  createA2AExecutor: () => ({
    execute: (ctx: RequestContext, bus: ExecutionEventBus) => {
      mockCalls.push(ctx);
      return mockScript(ctx, bus);
    },
    cancelTask: async () => undefined,
  }),
}));

import { format } from "util";
import { maxDuration, DELETE, GET, POST } from "./route";
import type { ExecutionEventBus, RequestContext } from "@a2a-js/sdk/server";
import { AgentEvent } from "@a2a-js/sdk/server";
import { Task, TaskArtifactUpdateEvent, TaskStatusUpdateEvent } from "@a2a-js/sdk";

// ---------------------------------------------------------------------------
// The fake executor
// ---------------------------------------------------------------------------

type Script = (ctx: RequestContext, bus: ExecutionEventBus) => Promise<void>;

const ANSWER = "Hello from the fake.";
const QUESTION = "What did you build at Illumina?";
const SECRET_QUESTION = "SECRET-QUESTION-7f3a what did Titus build";
const SECRET_JD = "SECRET-JD-91bc " + "Senior GenAI engineer to build production RAG and agent systems. ".repeat(2);

// Declared with `mock` so jest's hoisting allows the factory above to reach them. The factory only reads
// them when the executor is called, which is after this module has finished loading.
const mockCalls: RequestContext[] = [];
let mockScript: Script = completeScript;

function taskEvent(ctx: RequestContext) {
  return AgentEvent.task(
    Task.fromJSON({ id: ctx.taskId, contextId: ctx.contextId, status: { state: "TASK_STATE_SUBMITTED" } })
  );
}

function statusEvent(ctx: RequestContext, state: string) {
  return AgentEvent.statusUpdate(
    TaskStatusUpdateEvent.fromJSON({
      taskId: ctx.taskId,
      contextId: ctx.contextId,
      status: { state, timestamp: new Date().toISOString() },
    })
  );
}

function artifactEvent(ctx: RequestContext, text: string) {
  return AgentEvent.artifactUpdate(
    TaskArtifactUpdateEvent.fromJSON({
      taskId: ctx.taskId,
      contextId: ctx.contextId,
      artifact: { artifactId: "answer", name: "answer", parts: [{ text }] },
      append: false,
      lastChunk: true,
    })
  );
}

/** Task, WORKING, one artifact, COMPLETED, then the bus closes. */
function completeScript(ctx: RequestContext, bus: ExecutionEventBus): Promise<void> {
  bus.publish(taskEvent(ctx));
  bus.publish(statusEvent(ctx, "TASK_STATE_WORKING"));
  bus.publish(artifactEvent(ctx, ANSWER));
  bus.publish(statusEvent(ctx, "TASK_STATE_COMPLETED"));
  bus.finished();
  return Promise.resolve();
}

/** Starts, then runs until the caller leaves (its abort signal fires), and only then closes. */
function waitingScript(ctx: RequestContext, bus: ExecutionEventBus): Promise<void> {
  bus.publish(taskEvent(ctx));
  bus.publish(statusEvent(ctx, "TASK_STATE_WORKING"));
  const signal = ctx.context.state.get("a2a-abort") as AbortSignal;
  return new Promise<void>((resolve) => {
    const done = () => {
      bus.finished();
      resolve();
    };
    if (signal.aborted) done();
    else signal.addEventListener("abort", done, { once: true });
  });
}

// ---------------------------------------------------------------------------
// Keys: every test gets its own key names, so limiter and task-store state never leak between tests.
// ---------------------------------------------------------------------------

const ORIGINAL_ENV = {
  A2A_API_KEYS: process.env.A2A_API_KEYS,
  MCP_API_KEYS: process.env.MCP_API_KEYS,
  A2A_OPENAI_API_KEY: process.env.A2A_OPENAI_API_KEY,
};

let clientCounter = 0;
const registry = new Map<string, string>();

type Client = { name: string; key: string };

function newClient(): Client {
  clientCounter++;
  const name = `tester${clientCounter}`;
  const key = `key${clientCounter}${"x".repeat(40)}`;
  registry.set(name, key);
  process.env.A2A_API_KEYS = [...registry].map(([n, k]) => `${n}=${k}`).join(",");
  return { name, key };
}

// ---------------------------------------------------------------------------
// Requests and responses
// ---------------------------------------------------------------------------

const URL_BASE = "https://introducing-titus.vercel.app/api/a2a";
const IP = "203.0.113.9";

type Call = {
  key?: string | null;
  /** The A2A-Version header; omitted when undefined. */
  version?: string;
  /** The content-type header; `null` sends none at all. */
  contentType?: string | null;
  headers?: Record<string, string>;
  /** The caller's own signal, as a Request carries it; omitted when undefined. */
  signal?: AbortSignal;
};

/** A Request with the given body. A string body would get a text/plain type of its own, so bodies are bytes. */
function request(body: BodyInit | ReadableStream<Uint8Array> | null, c: Call = {}, method = "POST"): Request {
  const headers = new Headers({ "x-forwarded-for": IP });
  if (c.contentType !== null) headers.set("content-type", c.contentType ?? "application/json");
  if (c.key) headers.set("authorization", `Bearer ${c.key}`);
  if (c.version !== undefined) headers.set("A2A-Version", c.version);
  for (const [k, v] of Object.entries(c.headers ?? {})) headers.set(k, v);
  const init: RequestInit & { duplex?: "half" } = { method, headers };
  if (body !== null) init.body = body;
  if (body instanceof ReadableStream) init.duplex = "half";
  if (c.signal) init.signal = c.signal;
  return new Request(URL_BASE, init);
}

/** UTF-8 bytes as a concrete buffer, which a Request body accepts. */
const encodeText = (text: string): Uint8Array<ArrayBuffer> => Uint8Array.from(new TextEncoder().encode(text));
const bytesOf = (value: unknown): Uint8Array<ArrayBuffer> => encodeText(JSON.stringify(value));

type Rpc = {
  jsonrpc?: string;
  id?: string | number | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: Record<string, unknown> };
};

// Error codes named in the contract.
const INVALID_JSON = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const CONTENT_TYPE_NOT_SUPPORTED = -32005;
const TASK_NOT_FOUND = -32001;
const VERSION_NOT_SUPPORTED = -32009;
const RATE_LIMITED = -32029;

let nextId = 1000;

/** One JSON-RPC call through POST. The version defaults to 1.0, the one the agent card declares. */
async function rpc(
  method: string,
  params: unknown,
  c: Call,
  id: number | string = nextId++
): Promise<{ res: Response; msg: Rpc }> {
  const res = await POST(request(bytesOf({ jsonrpc: "2.0", id, method, params }), { version: "1.0", ...c }));
  const msg = JSON.parse(await res.text()) as Rpc;
  return { res, msg };
}

const textMessage = (text: string) => ({ messageId: `m${nextId++}`, role: "ROLE_USER", parts: [{ text }] });
const jdMessage = (jobDescription: string) => ({
  messageId: `m${nextId++}`,
  role: "ROLE_USER",
  parts: [{ data: { jobDescription } }],
});

const ask = (key: string, question = QUESTION) => rpc("SendMessage", { message: textMessage(question) }, { key });

function errorOf(msg: Rpc) {
  expect(msg.error).toBeDefined();
  return msg.error!;
}

function taskOf(msg: Rpc): { id: string; status: { state: string }; artifacts?: { parts: { text?: string }[] }[] } {
  expect(msg.result?.task).toBeDefined();
  return msg.result!.task as { id: string; status: { state: string }; artifacts?: { parts: { text?: string }[] }[] };
}

/** The data events of an SSE body, one parsed JSON-RPC message each. */
function sseMessages(text: string): Rpc[] {
  return text
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => JSON.parse(line.slice("data:".length).trim()) as Rpc);
}

/** A body that must never be read: the stream records a pull, which only a read causes. */
function unreadBody() {
  let touched = false;
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        touched = true;
        controller.error(new Error("body was read"));
      },
    },
    { highWaterMark: 0 }
  );
  return { body, touched: () => touched };
}

async function until(pred: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error("timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

function restoreEnv(name: keyof typeof ORIGINAL_ENV) {
  const value = ORIGINAL_ENV[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

beforeEach(() => {
  registry.clear();
  mockCalls.length = 0;
  mockScript = completeScript;
  process.env.A2A_API_KEYS = "";
  delete process.env.MCP_API_KEYS;
  process.env.A2A_OPENAI_API_KEY = "sk-test-not-real";
});

afterEach(() => {
  jest.restoreAllMocks();
  restoreEnv("A2A_API_KEYS");
  restoreEnv("MCP_API_KEYS");
  restoreEnv("A2A_OPENAI_API_KEY");
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("route module", () => {
  it("sets maxDuration to 120 seconds", () => {
    expect(maxDuration).toBe(120);
  });
});

describe("authentication", () => {
  it.each([
    ["no key", "none"],
    ["a wrong key", "wrong"],
    ["an MCP key (not an A2A key)", "mcp"],
  ])("refuses %s with 401 before the body is read", async (_label, kind) => {
    newClient(); // a valid A2A key is configured, so the refusal is about the presented key alone
    if (kind === "mcp") process.env.MCP_API_KEYS = `mcp-only=${"m".repeat(40)}`;
    const key = kind === "none" ? null : kind === "wrong" ? "w".repeat(40) : "m".repeat(40);
    const logs = jest.spyOn(console, "log").mockImplementation(() => undefined);
    const { body, touched } = unreadBody();

    const res = await POST(request(body, { key }));

    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe('Bearer realm="titus-agent"');
    expect(await res.json()).toEqual({
      error: "This A2A agent is private. Write to tituslhy@gmail.com for a key.",
    });
    expect(touched()).toBe(false);
    expect(logs).toHaveBeenCalledWith(JSON.stringify({ event: "a2a_auth_refused" }));
    expect(mockCalls).toHaveLength(0);
  });

  it("refuses with 401 when a valid key is presented but A2A_API_KEYS is unset", async () => {
    process.env.A2A_API_KEYS = "";
    jest.spyOn(console, "log").mockImplementation(() => undefined);
    const res = await POST(request(bytesOf({ jsonrpc: "2.0", id: 1, method: "GetTask", params: { id: "x" } }), { key: "k".repeat(40) }));
    expect(res.status).toBe(401);
  });

  it("answers 503 unavailable with a valid key when A2A_OPENAI_API_KEY is unset", async () => {
    const client = newClient();
    delete process.env.A2A_OPENAI_API_KEY;
    const res = await POST(request(bytesOf({ jsonrpc: "2.0", id: 1, method: "SendMessage", params: {} }), { key: client.key }));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "unavailable" });
    expect(mockCalls).toHaveLength(0);
  });

  it("checks the key before the OpenAI key: no key with the OpenAI key unset is 401, not 503", async () => {
    delete process.env.A2A_OPENAI_API_KEY;
    jest.spyOn(console, "log").mockImplementation(() => undefined);
    const res = await POST(request(bytesOf({ jsonrpc: "2.0", id: 1, method: "SendMessage", params: {} }), { key: null }));
    expect(res.status).toBe(401);
  });
});

describe("body cap", () => {
  const LIMIT = 40 * 1024;

  it("refuses a body over 40 KB by its declared content-length with 413, without reading it", async () => {
    const client = newClient();
    const { body, touched } = unreadBody();
    const res = await POST(
      request(body, { key: client.key, headers: { "content-length": String(LIMIT + 1) } })
    );
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "request_too_large" });
    expect(touched()).toBe(false);
  });

  it("refuses a chunked body over 40 KB with no content-length, with 413", async () => {
    const client = newClient();
    const chunk = Uint8Array.from({ length: 10 * 1024 }, () => 97);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < 5; i++) controller.enqueue(chunk);
        controller.close();
      },
    });
    const req = request(stream, { key: client.key });
    expect(req.headers.get("content-length")).toBeNull();

    const res = await POST(req);
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "request_too_large" });
    expect(mockCalls).toHaveLength(0);
  });

  it("accepts a body of exactly 40 KB", async () => {
    const client = newClient();
    const base = { jsonrpc: "2.0", id: 7, method: "SendMessage", params: { message: textMessage("") } };
    const emptyLength = bytesOf(base).length;
    const padded = {
      ...base,
      params: { message: textMessage("a".repeat(LIMIT - emptyLength)) },
    };
    const bytes = bytesOf(padded);
    expect(bytes.length).toBe(LIMIT);

    const res = await POST(request(bytes, { key: client.key, version: "1.0" }));
    expect(res.status).toBe(200);
    expect(res.status).not.toBe(413);
  });
});

describe("body parsing and content type", () => {
  it("answers a body that is not JSON with a parse error in a JSON-RPC envelope, HTTP 200", async () => {
    const client = newClient();
    const res = await POST(request(encodeText("{not json"), { key: client.key, version: "1.0" }));
    expect(res.status).toBe(200);
    const msg = (await res.json()) as Rpc;
    expect(msg.jsonrpc).toBe("2.0");
    expect(msg.id).toBeNull();
    expect(errorOf(msg).code).toBe(INVALID_JSON);
  });

  it("answers a text/plain content type with content-type-not-supported, HTTP 200", async () => {
    const client = newClient();
    const res = await POST(
      request(bytesOf({ jsonrpc: "2.0", id: 3, method: "GetTask", params: { id: "x" } }), {
        key: client.key,
        version: "1.0",
        contentType: "text/plain",
      })
    );
    expect(res.status).toBe(200);
    expect(errorOf((await res.json()) as Rpc).code).toBe(CONTENT_TYPE_NOT_SUPPORTED);
  });

  it("accepts a request with no content-type at all", async () => {
    const client = newClient();
    const res = await POST(
      request(bytesOf({ jsonrpc: "2.0", id: 4, method: "GetTask", params: { id: "no-such-task" } }), {
        key: client.key,
        version: "1.0",
        contentType: null,
      })
    );
    expect(res.status).toBe(200);
    // It got as far as the task lookup, so the content type did not stop it.
    expect(errorOf((await res.json()) as Rpc).code).toBe(TASK_NOT_FOUND);
  });

  it.each([
    ["a JSON array", [{ jsonrpc: "2.0", id: 1, method: "GetTask", params: {} }]],
    ["a bare number", 42],
    ["a bare string", "SendMessage"],
  ])("answers %s with invalid request, HTTP 200", async (_label, payload) => {
    const client = newClient();
    const res = await POST(request(bytesOf(payload), { key: client.key, version: "1.0" }));
    expect(res.status).toBe(200);
    expect(errorOf((await res.json()) as Rpc).code).toBe(INVALID_REQUEST);
    expect(mockCalls).toHaveLength(0);
  });
});

describe("methods", () => {
  it.each([
    "ListTasks",
    "SubscribeToTask",
    "message/send",
    "tasks/get",
    "CreateTaskPushNotificationConfig",
    "GetExtendedAgentCard",
  ])("answers %s with method-not-found under the request's id, and never calls the executor", async (method) => {
    const client = newClient();
    const { res, msg } = await rpc(method, {}, { key: client.key }, "req-77");
    expect(res.status).toBe(200);
    expect(msg.id).toBe("req-77");
    const error = errorOf(msg);
    expect(error.code).toBe(METHOD_NOT_FOUND);
    expect(error.message).toBe("Method not found");
    expect(mockCalls).toHaveLength(0);
  });

  it("refuses SendMessage with returnImmediately set, before the executor runs", async () => {
    const client = newClient();
    const { res, msg } = await rpc(
      "SendMessage",
      { message: textMessage(QUESTION), configuration: { returnImmediately: true } },
      { key: client.key }
    );
    expect(res.status).toBe(200);
    const error = errorOf(msg);
    expect(error.code).toBe(INVALID_PARAMS);
    expect(error.message).toContain("returnImmediately is not supported");
    expect(mockCalls).toHaveLength(0);
  });

  it.each([
    ["return_immediately: true (snake case)", { return_immediately: true }],
    ["returnImmediately: 1 (a number)", { returnImmediately: 1 }],
    ["returnImmediately: \"true\" (a string)", { returnImmediately: "true" }],
    ["returnImmediately: \"false\" (a string, still truthy)", { returnImmediately: "false" }],
  ])("refuses SendMessage with configuration %s as invalid params, with no model call", async (_label, configuration) => {
    const client = newClient();
    const { res, msg } = await rpc("SendMessage", { message: textMessage(QUESTION), configuration }, { key: client.key });
    expect(res.status).toBe(200);
    const error = errorOf(msg);
    expect(error.code).toBe(INVALID_PARAMS);
    expect(error.message).toBe("returnImmediately is not supported");
    expect(mockCalls).toHaveLength(0);
  });

  it.each<[string, Record<string, unknown> | undefined]>([
    ["returnImmediately: false", { returnImmediately: false }],
    ["returnImmediately: false beside return_immediately: true (camelCase wins)", { returnImmediately: false, return_immediately: true }],
    ["an empty configuration", {}],
    ["no configuration at all", undefined],
  ])("still completes SendMessage with %s", async (_label, configuration) => {
    const client = newClient();
    const params: Record<string, unknown> = { message: textMessage(QUESTION) };
    if (configuration !== undefined) params.configuration = configuration;
    const { msg } = await rpc("SendMessage", params, { key: client.key, version: "1.0" });
    expect(taskOf(msg).status.state).toBe("TASK_STATE_COMPLETED");
    expect(mockCalls).toHaveLength(1);
  });

  it("does not count refused returnImmediately calls against the ask limit of 10 a minute", async () => {
    const client = newClient();
    for (let i = 0; i < 12; i++) {
      const { msg } = await rpc(
        "SendMessage",
        { message: textMessage(QUESTION), configuration: { returnImmediately: true } },
        { key: client.key }
      );
      expect(errorOf(msg).code).toBe(INVALID_PARAMS);
    }
    expect(mockCalls).toHaveLength(0);

    // All ten asks still go through: the refusals used none of the budget.
    for (let i = 0; i < 10; i++) {
      const { msg } = await ask(client.key, `${QUESTION} ${i}`);
      expect(msg.result).toBeDefined();
    }
    expect(mockCalls).toHaveLength(10);

    // The eleventh is limited, so the limiter itself is still working.
    const { msg } = await ask(client.key);
    expect(errorOf(msg).code).toBe(RATE_LIMITED);
    expect(mockCalls).toHaveLength(10);
  });

  it("still streams SendStreamingMessage with configuration { return_immediately: true }", async () => {
    const client = newClient();
    const res = await POST(
      request(
        bytesOf({
          jsonrpc: "2.0",
          id: 21,
          method: "SendStreamingMessage",
          params: { message: textMessage(QUESTION), configuration: { return_immediately: true } },
        }),
        { key: client.key, version: "1.0" }
      )
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/event-stream");

    const events = sseMessages(await res.text());
    const states = events
      .map((event) => event.result?.statusUpdate as { status: { state: string } } | undefined)
      .filter((update): update is { status: { state: string } } => update !== undefined)
      .map((update) => update.status.state);
    expect(states).toEqual(["TASK_STATE_WORKING", "TASK_STATE_COMPLETED"]);
    expect(mockCalls).toHaveLength(1);
  });
});

describe("protocol version", () => {
  it("refuses a call with no A2A-Version header (read as 0.3) with version-not-supported, HTTP 200", async () => {
    const client = newClient();
    const res = await POST(
      request(bytesOf({ jsonrpc: "2.0", id: 5, method: "SendMessage", params: { message: textMessage(QUESTION) } }), {
        key: client.key,
      })
    );
    expect(res.status).toBe(200);
    expect(errorOf((await res.json()) as Rpc).code).toBe(VERSION_NOT_SUPPORTED);
    expect(mockCalls).toHaveLength(0);
  });

  it("refuses an explicit 0.3 with version-not-supported", async () => {
    const client = newClient();
    const { res, msg } = await rpc("SendMessage", { message: textMessage(QUESTION) }, { key: client.key, version: "0.3" });
    expect(res.status).toBe(200);
    expect(errorOf(msg).code).toBe(VERSION_NOT_SUPPORTED);
    expect(mockCalls).toHaveLength(0);
  });

  it("proceeds with 1.0", async () => {
    const client = newClient();
    const { msg } = await rpc("SendMessage", { message: textMessage(QUESTION) }, { key: client.key, version: "1.0" });
    expect(taskOf(msg).status.state).toBe("TASK_STATE_COMPLETED");
    expect(mockCalls).toHaveLength(1);
  });
});

describe("skill routing", () => {
  it("fails closed when a SendMessage has no readable message", async () => {
    const client = newClient();
    const { msg } = await rpc("SendMessage", {}, { key: client.key });
    expect(errorOf(msg).code).toBe(INVALID_PARAMS);
    expect(mockCalls).toHaveLength(0);
  });

  it("fails closed when the message is not an object", async () => {
    const client = newClient();
    const { msg } = await rpc("SendStreamingMessage", { message: "hello" }, { key: client.key });
    expect(errorOf(msg).code).toBe(INVALID_PARAMS);
    expect(mockCalls).toHaveLength(0);
  });
});

describe("per-key limits", () => {
  it("limits the 11th ask in a minute for one key, with retryAfterSeconds, and leaves the others alone", async () => {
    const client = newClient();
    const other = newClient();
    for (let i = 0; i < 10; i++) {
      const { msg } = await ask(client.key, `${QUESTION} ${i}`);
      expect(msg.result).toBeDefined();
    }
    expect(mockCalls).toHaveLength(10);

    const { msg } = await ask(client.key);
    const error = errorOf(msg);
    expect(error.code).toBe(RATE_LIMITED);
    expect(error.message).toBe("rate_limited");
    const retry = error.data?.retryAfterSeconds;
    expect(typeof retry).toBe("number");
    expect(retry as number).toBeGreaterThanOrEqual(1);
    expect(mockCalls).toHaveLength(10);

    // Task lookups are not limited.
    const lookup = await rpc("GetTask", { id: "not-a-real-task" }, { key: client.key });
    expect(errorOf(lookup.msg).code).toBe(TASK_NOT_FOUND);

    // A different key name is unaffected.
    const { msg: otherMsg } = await ask(other.key);
    expect(otherMsg.result).toBeDefined();
    expect(mockCalls).toHaveLength(11);
  });

  it("limits the 6th fit brief in ten minutes for one key", async () => {
    const client = newClient();
    const jd = "Senior GenAI engineer to build production RAG and multi-agent systems on Kubernetes, with evaluation.";
    for (let i = 0; i < 5; i++) {
      const { msg } = await rpc("SendMessage", { message: jdMessage(jd) }, { key: client.key });
      expect(msg.result).toBeDefined();
    }
    const { msg } = await rpc("SendMessage", { message: jdMessage(jd) }, { key: client.key });
    expect(errorOf(msg).code).toBe(RATE_LIMITED);
    expect(mockCalls).toHaveLength(5);
  });

  it("logs a limited call as a2a_call with its skill and key name, and nothing of the question", async () => {
    const client = newClient();
    for (let i = 0; i < 10; i++) await ask(client.key);
    const logs = jest.spyOn(console, "log").mockImplementation(() => undefined);

    await ask(client.key, SECRET_QUESTION);

    expect(logs).toHaveBeenCalledWith(
      JSON.stringify({ event: "a2a_call", skill: "ask", client: client.name, ms: 0, status: "limited", limited: true })
    );
  });
});

describe("execution", () => {
  it("runs SendMessage to one JSON response, with the caller's name, version and abort signal on the context", async () => {
    const client = newClient();
    const { res, msg } = await rpc("SendMessage", { message: textMessage(QUESTION) }, { key: client.key, version: "1.0" }, 42);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/application\/json/);
    expect(msg.jsonrpc).toBe("2.0");
    expect(msg.id).toBe(42);

    const task = taskOf(msg);
    expect(task.status.state).toBe("TASK_STATE_COMPLETED");
    expect(task.artifacts?.[0].parts[0].text).toBe(ANSWER);

    expect(mockCalls).toHaveLength(1);
    const ctx = mockCalls[0];
    expect(ctx.context.user?.isAuthenticated).toBe(true);
    expect(ctx.context.user?.userName).toBe(client.name);
    expect(ctx.context.requestedVersion).toBe("1.0");
    expect(ctx.context.state.get("a2a-abort")).toBeInstanceOf(AbortSignal);
  });

  it("answers SendStreamingMessage as SSE: task, working, artifact, completed, and no final flag", async () => {
    const client = newClient();
    const res = await POST(
      request(bytesOf({ jsonrpc: "2.0", id: 9, method: "SendStreamingMessage", params: { message: textMessage(QUESTION) } }), {
        key: client.key,
        version: "1.0",
      })
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    expect(res.headers.get("cache-control")).toBe("no-cache");
    expect(res.headers.get("x-accel-buffering")).toBe("no");

    const text = await res.text();
    const events = sseMessages(text);

    const kinds = events.map((event) => {
      const keys = Object.keys(event.result ?? {});
      expect(keys).toHaveLength(1);
      return keys[0];
    });
    expect(kinds).toEqual(["task", "statusUpdate", "artifactUpdate", "statusUpdate"]);

    const statusStates = events
      .map((event) => event.result?.statusUpdate as { status: { state: string } } | undefined)
      .filter((update): update is { status: { state: string } } => update !== undefined)
      .map((update) => update.status.state);
    expect(statusStates).toEqual(["TASK_STATE_WORKING", "TASK_STATE_COMPLETED"]);

    for (const event of events) {
      expect(event.jsonrpc).toBe("2.0");
      expect(event.id).toBe(9);
    }

    const artifact = events[2].result?.artifactUpdate as { artifact: { parts: { text?: string }[] } };
    expect(artifact.artifact.parts[0].text).toBe(ANSWER);
    expect(text).not.toMatch(/"final"/);
  });

  it("answers a streaming call that fails before its first event as a plain JSON-RPC error, not SSE", async () => {
    const client = newClient();
    const res = await POST(
      request(
        bytesOf({
          jsonrpc: "2.0",
          id: 11,
          method: "SendStreamingMessage",
          params: { message: { ...textMessage(QUESTION), taskId: "no-such-task" } },
        }),
        { key: client.key, version: "1.0" }
      )
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).not.toBe("text/event-stream");
    const msg = (await res.json()) as Rpc;
    expect(msg.id).toBe(11);
    expect(errorOf(msg).code).toBe(TASK_NOT_FOUND);
  });

  it("aborts the signal the executor is watching when the caller cancels the response stream", async () => {
    const client = newClient();
    mockScript = waitingScript;
    const res = await POST(
      request(
        bytesOf({ jsonrpc: "2.0", id: 12, method: "SendStreamingMessage", params: { message: textMessage(QUESTION) } }),
        { key: client.key, version: "1.0" }
      )
    );
    expect(res.status).toBe(200);
    expect(res.body).not.toBeNull();

    const reader = res.body!.getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);

    expect(mockCalls).toHaveLength(1);
    const signal = mockCalls[0].context.state.get("a2a-abort") as AbortSignal;
    expect(signal.aborted).toBe(false);

    await reader.cancel();
    await until(() => signal.aborted);
    expect(signal.aborted).toBe(true);
  });

  it("aborts the signal the executor is watching when the caller's request signal aborts during a blocking SendMessage", async () => {
    const client = newClient();
    mockScript = waitingScript;
    const caller = new AbortController();
    const pending = POST(
      request(
        bytesOf({ jsonrpc: "2.0", id: 14, method: "SendMessage", params: { message: textMessage(QUESTION) } }),
        { key: client.key, version: "1.0", signal: caller.signal }
      )
    );

    await until(() => mockCalls.length > 0);
    const signal = mockCalls[0].context.state.get("a2a-abort") as AbortSignal;
    expect(signal.aborted).toBe(false);

    caller.abort();
    await until(() => signal.aborted);
    expect(signal.aborted).toBe(true);
    await pending;
  });

  it("does not throw for a request whose signal is already aborted, and the executor sees its signal aborted", async () => {
    const client = newClient();
    const caller = new AbortController();
    caller.abort();

    const response = await POST(
      request(
        bytesOf({ jsonrpc: "2.0", id: 15, method: "SendMessage", params: { message: textMessage(QUESTION) } }),
        { key: client.key, version: "1.0", signal: caller.signal }
      )
    );

    expect(response).toBeInstanceOf(Response);
    expect(mockCalls).toHaveLength(1);
    const signal = mockCalls[0].context.state.get("a2a-abort") as AbortSignal;
    expect(signal.aborted).toBe(true);
  });

  it("scopes tasks to the key that made them: its own GetTask finds the task, another key's gets task-not-found", async () => {
    const a = newClient();
    const b = newClient();

    const { msg: sent } = await ask(a.key);
    const taskId = taskOf(sent).id;

    const own = await rpc("GetTask", { id: taskId }, { key: a.key });
    // GetTask answers with the Task itself as `result` (only SendMessage wraps it as `{ task }`).
    expect((own.msg.result as { id?: string } | undefined)?.id).toBe(taskId);

    const other = await rpc("GetTask", { id: taskId }, { key: b.key });
    expect(errorOf(other.msg).code).toBe(TASK_NOT_FOUND);
    expect(other.msg.result).toBeUndefined();
  });
});

describe("a send naming a task that is still running", () => {
  const UNSUPPORTED_OPERATION = -32004;
  const STILL_RUNNING = "This task is still running. Send a new message without a taskId.";

  /**
   * The first call starts and then waits for the returned release(). Later calls complete at once, so the
   * rate-limit test can make more asks while the first run is still open.
   */
  function gateFirstRun(): () => void {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockScript = (ctx, bus) => {
      if (mockCalls.length > 1) return completeScript(ctx, bus);
      bus.publish(taskEvent(ctx));
      bus.publish(statusEvent(ctx, "TASK_STATE_WORKING"));
      return gate.then(() => {
        bus.publish(artifactEvent(ctx, ANSWER));
        bus.publish(statusEvent(ctx, "TASK_STATE_COMPLETED"));
        bus.finished();
      });
    };
    return () => release();
  }

  /** Polls GetTask (not limited) until the key's task reaches the state, so the store has caught up. */
  async function waitForState(key: string, taskId: string, state: string): Promise<void> {
    for (let i = 0; i < 400; i++) {
      const { msg } = await rpc("GetTask", { id: taskId }, { key });
      if ((msg.result as { status?: { state?: string } } | undefined)?.status?.state === state) return;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error(`task never reached ${state}`);
  }

  const sendAgain = (key: string, taskId: string, method: "SendMessage" | "SendStreamingMessage" = "SendMessage") =>
    rpc(method, { message: { ...textMessage(QUESTION), taskId } }, { key, version: "1.0" });

  it("refuses a SendMessage with UNSUPPORTED_OPERATION, runs nothing, and uses no rate slot; the first run still completes", async () => {
    const client = newClient();
    const release = gateFirstRun();
    const first = rpc("SendMessage", { message: textMessage(QUESTION) }, { key: client.key, version: "1.0" });
    await until(() => mockCalls.length === 1);
    const taskId = mockCalls[0].taskId;
    await waitForState(client.key, taskId, "TASK_STATE_WORKING");

    const { res, msg } = await sendAgain(client.key, taskId);
    expect(res.status).toBe(200);
    const error = errorOf(msg);
    expect(error.code).toBe(UNSUPPORTED_OPERATION);
    expect(error.message).toBe(STILL_RUNNING);
    expect(mockCalls).toHaveLength(1);

    // Twelve refusals, then nine more asks: the refusals used none of the ten a minute, so only the tenth
    // overall (the first run is one of them) is limited.
    for (let i = 0; i < 12; i++) {
      const { msg: again } = await sendAgain(client.key, taskId);
      expect(errorOf(again).code).toBe(UNSUPPORTED_OPERATION);
    }
    expect(mockCalls).toHaveLength(1);
    for (let i = 0; i < 9; i++) {
      const { msg: ok } = await ask(client.key, `${QUESTION} ${i}`);
      expect(ok.result).toBeDefined();
    }
    expect(mockCalls).toHaveLength(10);
    const { msg: limited } = await ask(client.key);
    expect(errorOf(limited).code).toBe(RATE_LIMITED);

    release();
    const { msg: firstMsg } = await first;
    expect(taskOf(firstMsg).status.state).toBe("TASK_STATE_COMPLETED");
    expect(taskOf(firstMsg).artifacts?.[0].parts[0].text).toBe(ANSWER);
    expect(mockCalls).toHaveLength(10);
  });

  it("refuses a SendStreamingMessage the same way, as a plain JSON-RPC error and not SSE, and the stream still completes", async () => {
    const client = newClient();
    const release = gateFirstRun();
    const firstRes = await POST(
      request(
        bytesOf({ jsonrpc: "2.0", id: 31, method: "SendStreamingMessage", params: { message: textMessage(QUESTION) } }),
        { key: client.key, version: "1.0" }
      )
    );
    expect(firstRes.headers.get("content-type")).toBe("text/event-stream");
    // The SSE events are consumed as the body is read, so drain it in the background; the store only catches up then.
    const reader = firstRes.body!.getReader();
    let streamed = "";
    const draining = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        streamed += new TextDecoder().decode(value);
      }
    })();
    await until(() => mockCalls.length === 1);
    const taskId = mockCalls[0].taskId;
    await waitForState(client.key, taskId, "TASK_STATE_WORKING");

    const { res, msg } = await sendAgain(client.key, taskId, "SendStreamingMessage");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).not.toBe("text/event-stream");
    expect(errorOf(msg).code).toBe(UNSUPPORTED_OPERATION);
    expect(errorOf(msg).message).toBe(STILL_RUNNING);
    expect(mockCalls).toHaveLength(1);

    release();
    await draining;
    const events = sseMessages(streamed);
    const states = events
      .map((event) => event.result?.statusUpdate as { status: { state: string } } | undefined)
      .filter((update): update is { status: { state: string } } => update !== undefined)
      .map((update) => update.status.state);
    expect(states).toEqual(["TASK_STATE_WORKING", "TASK_STATE_COMPLETED"]);
    expect(mockCalls).toHaveLength(1);
  });

  it("answers another key naming that task with the SDK's not-found, the same as for a task that never existed", async () => {
    const owner = newClient();
    const other = newClient();
    const release = gateFirstRun();
    const first = rpc("SendMessage", { message: textMessage(QUESTION) }, { key: owner.key, version: "1.0" });
    await until(() => mockCalls.length === 1);
    const taskId = mockCalls[0].taskId;
    await waitForState(owner.key, taskId, "TASK_STATE_WORKING");

    const { msg: theirs } = await sendAgain(other.key, taskId);
    const { msg: unknown } = await sendAgain(other.key, "task-that-never-existed");
    // The SDK echoes the id the caller sent, so the message differs by that id alone; code and reason match.
    const error = errorOf(theirs);
    expect(error.code).toBe(TASK_NOT_FOUND);
    expect(error.message).toBe(`Task not found: ${taskId}`);
    expect(error.data).toEqual(errorOf(unknown).data);
    expect(errorOf(unknown).code).toBe(TASK_NOT_FOUND);
    expect(mockCalls).toHaveLength(1);

    release();
    await first;
  });
});

describe("GET and DELETE", () => {
  it.each([
    ["GET", GET],
    ["DELETE", DELETE],
  ] as const)("answers %s with a valid key with 405, JSON, and Allow: POST", async (method, handler) => {
    const client = newClient();
    const res = await handler(request(null, { key: client.key }, method));
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("POST");
    expect(await res.json()).toEqual({ error: "method_not_allowed" });
  });

  it.each([
    ["GET", GET],
    ["DELETE", DELETE],
  ] as const)("answers %s with no key with 401, not 405", async (method, handler) => {
    const res = await handler(request(null, { key: null }, method));
    expect(res.status).toBe(401);
  });
});

describe("privacy of logs", () => {
  it("never writes the token, the key, the question, a job description or an IP to any console method", async () => {
    const client = newClient();
    const seen: string[] = [];
    const methods = ["log", "warn", "error", "info", "debug"] as const;
    for (const method of methods) {
      jest.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        seen.push(format(...args));
      });
    }

    // A refused call, a malformed one, a question, a job description and a limited question.
    await POST(request(bytesOf({ jsonrpc: "2.0", id: 1, method: "SendMessage" }), { key: "z".repeat(40) }));
    await POST(request(encodeText(SECRET_QUESTION), { key: client.key, version: "1.0" }));
    await ask(client.key, SECRET_QUESTION);
    await rpc("SendMessage", { message: jdMessage(SECRET_JD) }, { key: client.key });
    for (let i = 0; i < 10; i++) await ask(client.key);
    await ask(client.key, SECRET_QUESTION);

    const everything = seen.join("\n");
    expect(everything).not.toContain(client.key);
    expect(everything).not.toContain("z".repeat(40));
    expect(everything).not.toContain("SECRET-QUESTION");
    expect(everything).not.toContain("SECRET-JD");
    expect(everything).not.toContain(IP);
  });
});
