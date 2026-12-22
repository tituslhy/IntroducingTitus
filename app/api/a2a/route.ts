import { A2A_VERSION_HEADER, SSE_HEADERS, SendMessageRequest, formatSSEErrorEvent, formatSSEEvent } from "@a2a-js/sdk";
import { A2A_ERROR_CODE, ContentTypeNotSupportedError } from "@a2a-js/sdk/errors";
import { DefaultRequestHandler, JsonRpcTransportHandler, ServerCallContext, validateVersion } from "@a2a-js/sdk/server";
import { a2aRefusal, authenticateA2A } from "@/lib/a2a-auth";
import { buildAgentCard } from "@/lib/a2a-card";
import { ABORT_STATE_KEY, createA2AExecutor } from "@/lib/a2a-executor";
import { checkA2ALimit } from "@/lib/a2a-limits";
import { peekSkill } from "@/lib/a2a-message";
import { ExpiringTaskStore, TERMINAL } from "@/lib/a2a-task-store";
import { SITE_URL } from "@/lib/content";

// ---------------------------------------------------------------------------
// Ask Titus as an A2A agent: JSON-RPC over HTTP, A2A 1.0, private by key.
//
// The official SDK does the protocol (its request handler and JSON-RPC
// transport). What its Express adapter does around them, this route does too:
// the version check, the SSE framing, the user on the call context. Then the
// guards that are ours: the key, the body cap, a method allow-list, per-key
// limits. See docs/superpowers/specs/2026-12-12-a2a-agent-design.md.
//
// Never logged: a presented token or key, an IP, question text, a job
// description, answer text. The SDK itself logs task and message ids (random
// UUIDs, no content) on some errors; accepted, as they carry nothing personal.
// ---------------------------------------------------------------------------

export const maxDuration = 120;

const MAX_BODY_BYTES = 40 * 1024;
const ALLOWED_METHODS = new Set(["SendMessage", "SendStreamingMessage", "GetTask", "CancelTask"]);
const RATE_LIMITED = -32029;
const ENCODER = new TextEncoder();

// One handler and one task store per function instance: a handler per request would get a fresh store, and
// GetTask would never find anything. The card here keeps the production URL; the public card route rewrites it.
const store = new ExpiringTaskStore();
const card = buildAgentCard(SITE_URL);
const handler = new DefaultRequestHandler(card, store, createA2AExecutor());
const transport = new JsonRpcTransportHandler(handler);

type RpcId = string | number | null;
type RpcError = { code: number; message: string; data?: unknown };

const rpcError = (id: RpcId, error: RpcError) => Response.json({ jsonrpc: "2.0", id, error });
const idOf = (body: unknown): RpcId => {
  const id = typeof body === "object" && body !== null ? (body as { id?: unknown }).id : null;
  return typeof id === "string" || (typeof id === "number" && Number.isInteger(id)) ? id : null;
};
const json = (status: number, body: unknown, headers?: Record<string, string>) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** The body as text, or null once it passes the cap (read in chunks, so a chunked body is cut off as it arrives). */
async function readCapped(request: Request): Promise<string | null> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) return null;
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function POST(request: Request): Promise<Response> {
  // First, before anything is read: no key, a wrong key and no configured keys all get the same 401.
  const client = authenticateA2A(request.headers.get("authorization"));
  if (client === null) {
    console.log(JSON.stringify({ event: "a2a_auth_refused" }));
    return a2aRefusal();
  }
  // No fallback to OPENAI_API_KEY: this agent spends from its own capped project, or not at all.
  if (!process.env.A2A_OPENAI_API_KEY) return json(503, { error: "unavailable" });

  const text = await readCapped(request);
  if (text === null) return json(413, { error: "request_too_large" });

  const contentType = request.headers.get("content-type");
  if (contentType && contentType.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    const error = JsonRpcTransportHandler.mapToJSONRPCError(
      new ContentTypeNotSupportedError(`Unsupported Content-Type "${contentType}"; expected application/json.`)
    );
    return rpcError(null, error);
  }

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return rpcError(null, { code: A2A_ERROR_CODE.PARSE_ERROR, message: "Invalid JSON payload." });
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return rpcError(null, { code: A2A_ERROR_CODE.INVALID_REQUEST, message: "Invalid JSON-RPC Request." });
  }
  const id = idOf(body);
  const { method, params } = body as { method?: unknown; params?: unknown };

  if (typeof method !== "string" || !ALLOWED_METHODS.has(method)) {
    return rpcError(id, { code: A2A_ERROR_CODE.METHOD_NOT_FOUND, message: "Method not found" });
  }
  const isSend = method === "SendMessage" || method === "SendStreamingMessage";
  // A request without the header counts as 0.3, which this agent doesn't speak.
  const requestedVersion = request.headers.get(A2A_VERSION_HEADER) ?? "0.3";
  try {
    validateVersion(requestedVersion, card, "JSONRPC");
  } catch (err) {
    return rpcError(id, JsonRpcTransportHandler.mapToJSONRPCError(err));
  }

  // Aborted when the caller leaves, so a dropped stream stops the model loop instead of finishing it unseen.
  const controller = new AbortController();
  // A blocking SendMessage has no stream to cancel, so the request's own signal counts too.
  if (request.signal.aborted) controller.abort();
  else request.signal.addEventListener("abort", () => controller.abort(), { once: true });
  const context = new ServerCallContext({
    user: { isAuthenticated: true, userName: client },
    requestedVersion,
    state: new Map([[ABORT_STATE_KEY, controller.signal]]),
  });

  if (isSend) {
    const skill = peekSkill(body);
    // Fails closed: a send we can't classify gets no free pass around the limits.
    if (skill === null) return rpcError(id, { code: A2A_ERROR_CODE.INVALID_PARAMS, message: "Invalid message." });
    // Decoded with the SDK's own codec, so the checks below can't disagree with it about how a field is spelled.
    // Both come before the limit: a refusal costs nothing.
    let send: SendMessageRequest;
    try {
      send = SendMessageRequest.fromJSON(params);
    } catch {
      return rpcError(id, { code: A2A_ERROR_CODE.INVALID_PARAMS, message: "Invalid message." });
    }
    // Refused because the executor would outlive the response on Vercel.
    if (method === "SendMessage" && send.configuration?.returnImmediately) {
      return rpcError(id, { code: A2A_ERROR_CODE.INVALID_PARAMS, message: "returnImmediately is not supported" });
    }
    // A second run on a running task would take over its entry, out of CancelTask's reach. Loaded as this caller,
    // so another key's task is left to the SDK's not-found answer.
    const taskId = send.message?.taskId;
    const task = taskId ? await store.load(taskId, context) : undefined;
    if (task && !(task.status && TERMINAL.has(task.status.state))) {
      return rpcError(id, {
        code: A2A_ERROR_CODE.UNSUPPORTED_OPERATION,
        message: "This task is still running. Send a new message without a taskId.",
      });
    }
    const limit = checkA2ALimit(client, skill);
    if (limit.limited) {
      console.log(JSON.stringify({ event: "a2a_call", skill, client, ms: 0, status: "limited", limited: true }));
      return rpcError(id, {
        code: RATE_LIMITED,
        message: "rate_limited",
        data: { retryAfterSeconds: limit.retryAfterSeconds },
      });
    }
  }

  const result = await transport.handle(body as Record<string, unknown>, context);
  if (typeof (result as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] !== "function") {
    const single = result as { error?: { code?: number } };
    // As the SDK's adapter: a server fault is a 500, every other JSON-RPC error rides a 200.
    const status = single.error?.code === A2A_ERROR_CODE.INTERNAL_ERROR ? 500 : 200;
    return Response.json(result, { status });
  }

  // A stream. The first event decides between a plain error reply (nothing sent yet) and SSE, as the adapter does.
  const iterator = (result as AsyncGenerator<unknown, void, undefined>)[Symbol.asyncIterator]();
  let first: IteratorResult<unknown, void>;
  try {
    first = await iterator.next();
  } catch (err) {
    controller.abort();
    return rpcError(id, JsonRpcTransportHandler.mapToJSONRPCError(err));
  }

  const stream = new ReadableStream<Uint8Array>({
    start(out) {
      if (first.done) out.close();
      else out.enqueue(ENCODER.encode(formatSSEEvent(first.value)));
    },
    async pull(out) {
      if (first.done) return;
      try {
        const next = await iterator.next();
        if (next.done) out.close();
        else out.enqueue(ENCODER.encode(formatSSEEvent(next.value)));
      } catch (err) {
        out.enqueue(
          ENCODER.encode(formatSSEErrorEvent({ jsonrpc: "2.0", id, error: JsonRpcTransportHandler.mapToJSONRPCError(err) }))
        );
        out.close();
      }
    },
    cancel() {
      controller.abort();
      void iterator.return?.(undefined)?.catch?.(() => {});
    },
  });
  return new Response(stream, { headers: SSE_HEADERS });
}

const notAllowed = async (request: Request): Promise<Response> => {
  if (authenticateA2A(request.headers.get("authorization")) === null) {
    console.log(JSON.stringify({ event: "a2a_auth_refused" }));
    return a2aRefusal();
  }
  return json(405, { error: "method_not_allowed" }, { allow: "POST" });
};

export { notAllowed as GET, notAllowed as DELETE };
