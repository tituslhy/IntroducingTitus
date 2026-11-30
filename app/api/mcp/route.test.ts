/**
 * @jest-environment node
 */

// The route searches with Jev. Only searchMyWriting is replaced; everything else in the module (the
// trace helpers, the real corpus) stays real.
jest.mock("@/lib/writing-search", () => ({
  ...jest.requireActual("@/lib/writing-search"),
  searchMyWriting: jest.fn(),
}));

import { readFileSync } from "fs";
import { join } from "path";
import { format } from "util";
import { NextRequest } from "next/server";
import { ARTICLES } from "@/lib/articles";
import { mediumPostId } from "@/lib/citation-ledger";
import { searchMyWriting, type FoundArticle, type SearchFallback, type SearchTrace } from "@/lib/writing-search";
import { GET, POST, DELETE } from "./route";

const searchMock = searchMyWriting as unknown as jest.Mock;

const URL_BASE = "https://introducing-titus.vercel.app/api/mcp";
const SECRET = "secret-topic-xyz";

// Every request in this file presents KEY, held by the caller named "tester" (set in beforeEach).
const KEY = "a".repeat(40);
const OTHER_KEY = "b".repeat(40);
const ORIGINAL_KEYS = process.env.MCP_API_KEYS;

// ---------------------------------------------------------------------------
// Requests and responses
// ---------------------------------------------------------------------------

// Limiters live at module scope, so every test gets its own IP unless it needs to share one.
let ipCounter = 0;
const freshIp = () => {
  ipCounter++;
  return `198.51.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`;
};

let rpcId = 0;

const baseHeaders = (ip: string): Record<string, string> => ({
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
  "x-forwarded-for": ip,
});

const headersFor = (ip: string, key: string = KEY): Record<string, string> => ({
  ...baseHeaders(ip),
  authorization: `Bearer ${key}`,
});

function mcpRequest(body: unknown, ip: string, key?: string): NextRequest {
  return new NextRequest(URL_BASE, { method: "POST", body: JSON.stringify(body), headers: headersFor(ip, key) });
}

type RpcResponse = {
  jsonrpc?: string;
  id?: number | string | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: unknown };
};

/** Parses a JSON or SSE (`data: {...}`) response body into one JSON-RPC message. */
async function parseRpc(res: Response): Promise<RpcResponse | undefined> {
  const text = await res.text();
  if (!text.trim()) return undefined;
  if ((res.headers.get("content-type") ?? "").includes("text/event-stream")) {
    const messages = text
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => JSON.parse(line.slice("data:".length).trim()) as RpcResponse);
    return messages.find((m) => m.result !== undefined || m.error !== undefined) ?? messages[messages.length - 1];
  }
  return JSON.parse(text) as RpcResponse;
}

/** One JSON-RPC request, with no session header carried over from anything before it. */
async function rpc(method: string, params: Record<string, unknown> | undefined, ip: string, key?: string): Promise<RpcResponse | undefined> {
  rpcId++;
  const res = await POST(mcpRequest({ jsonrpc: "2.0", id: rpcId, method, params }, ip, key));
  return parseRpc(res);
}

type ToolResult = { content: { type: string; text: string }[]; isError?: boolean; structuredContent?: unknown };

async function callTool(name: string, args: Record<string, unknown>, ip: string, key?: string): Promise<ToolResult> {
  const msg = await rpc("tools/call", { name, arguments: args }, ip, key);
  if (!msg?.result) throw new Error(`tools/call ${name} gave no result: ${JSON.stringify(msg)}`);
  return msg.result as unknown as ToolResult;
}

const textOf = (r: ToolResult): string => r.content[0].text;

type CardSection = { key: string; heading: string };
type Card = { id: string; title: string; url: string; sections: CardSection[]; body?: unknown; topic: string };
type SearchPageJson = { articles: Card[]; remaining: number; cursor?: string; note?: string };

const pageOf = (r: ToolResult): SearchPageJson => JSON.parse(textOf(r)) as SearchPageJson;

// ---------------------------------------------------------------------------
// Search mock: real corpus entries, shaped like FoundArticle.
// ---------------------------------------------------------------------------

const hits = (count = 7): FoundArticle[] =>
  ARTICLES.slice(0, count).map((a, i) => ({
    slug: a.slug,
    title: a.title,
    url: a.url,
    publishedAt: a.publishedAt,
    ...(a.coAuthors && { coAuthors: a.coAuthors }),
    body: a.body,
    outline: a.outline,
    ...(a.sectionNotes && { sectionNotes: a.sectionNotes }),
    relevance: 0.9 - i * 0.05,
    score: 3 - i * 0.1,
  }));

const traceWith = (fallback: SearchFallback): SearchTrace => ({
  startedAt: Date.now(),
  catalogSize: ARTICLES.length,
  model: null,
  shortlist: [],
  nearMisses: [],
  ranked: [],
  stage1Ms: 0,
  stage2Ms: null,
  totalMs: 0,
  fallback,
  errors: [],
});

/** Makes the mocked search answer with `found`, reporting `fallback` through onTrace as the real search does. */
function searchReturns(found: FoundArticle[], fallback: SearchFallback = "none") {
  searchMock.mockImplementation(async (_query: string, options?: { onTrace?: (t: SearchTrace) => void }) => {
    options?.onTrace?.(traceWith(fallback));
    return found;
  });
}

// ---------------------------------------------------------------------------
// Console spies: the logging anti-goal is checked against every console method.
// ---------------------------------------------------------------------------

const CONSOLE_METHODS = ["log", "warn", "error", "info", "debug"] as const;
type ConsoleSpies = Record<(typeof CONSOLE_METHODS)[number], jest.SpyInstance>;

function spyConsole(): ConsoleSpies {
  const spies = {} as ConsoleSpies;
  for (const m of CONSOLE_METHODS) spies[m] = jest.spyOn(console, m).mockImplementation(() => {});
  return spies;
}

/** Everything any console method was called with, flattened to one string. */
function allLogged(spies: ConsoleSpies): string {
  return CONSOLE_METHODS.flatMap((m) => spies[m].mock.calls.map((args: unknown[]) => format(...args))).join("\n");
}

/** The parsed `mcp_tool` log lines. */
function mcpToolLines(spies: ConsoleSpies): Record<string, unknown>[] {
  return spies.log.mock.calls
    .map((args: unknown[]) => args[0])
    .filter((a): a is string => typeof a === "string" && a.startsWith('{"event":"mcp_tool"'))
    .map((a) => JSON.parse(a) as Record<string, unknown>);
}

// Every test runs with console silenced; the logging tests read what was written through these spies.
let spies: ConsoleSpies;
beforeEach(() => {
  process.env.MCP_API_KEYS = `tester=${KEY}`;
  searchMock.mockReset();
  searchReturns(hits());
  spies = spyConsole();
});

afterEach(() => {
  if (ORIGINAL_KEYS === undefined) delete process.env.MCP_API_KEYS;
  else process.env.MCP_API_KEYS = ORIGINAL_KEYS;
  jest.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// 1. Handshake and tool listing, with no session carried between calls
// ---------------------------------------------------------------------------

describe("handshake and tools/list (stateless, no session header)", () => {
  it("initialize names the server and tells clients to cite title and Medium URL", async () => {
    const msg = await rpc(
      "initialize",
      { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test-client", version: "0.0.1" } },
      freshIp()
    );
    expect(msg?.error).toBeUndefined();
    const result = msg?.result as { serverInfo: { name: string }; instructions: string; protocolVersion: string };
    expect(result.serverInfo.name).toBe("titus-writing");
    expect(result.instructions).toMatch(/title/i);
    expect(result.instructions).toMatch(/Medium URL/);
  });

  it("notifications/initialized is accepted (202 or 200)", async () => {
    const res = await POST(mcpRequest({ jsonrpc: "2.0", method: "notifications/initialized" }, freshIp()));
    expect([200, 202]).toContain(res.status);
  });

  it("tools/list, called on its own, returns exactly the three tools with runtime JSON Schemas", async () => {
    const msg = await rpc("tools/list", {}, freshIp());
    const tools = (msg?.result as { tools: { name: string; inputSchema: Record<string, unknown>; annotations?: Record<string, unknown> }[] }).tools;

    expect(tools.map((t) => t.name).sort()).toEqual(["browse_writing", "read_article", "search_writing"]);
    for (const tool of tools) {
      expect(tool.inputSchema).toEqual(expect.objectContaining({ type: "object" }));
      expect(typeof tool.inputSchema.properties).toBe("object");
      expect(tool.inputSchema.properties).not.toBeNull();
      expect(tool.annotations?.readOnlyHint).toBe(true);
    }
  });

  it("search_writing's schema declares topics and cursor", async () => {
    const msg = await rpc("tools/list", {}, freshIp());
    const tools = (msg?.result as { tools: { name: string; inputSchema: { properties: Record<string, unknown> } }[] }).tools;
    const search = tools.find((t) => t.name === "search_writing");
    expect(Object.keys(search?.inputSchema.properties ?? {}).sort()).toEqual(["cursor", "topics"]);
  });

  it("a full handshake works when every call is a fresh request", async () => {
    const ip = freshIp();
    await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } }, ip);
    const res = await POST(mcpRequest({ jsonrpc: "2.0", method: "notifications/initialized" }, ip));
    expect([200, 202]).toContain(res.status);
    const list = await rpc("tools/list", {}, ip);
    expect((list?.result as { tools: unknown[] }).tools).toHaveLength(3);
  });
});

// ---------------------------------------------------------------------------
// 2. Host: the request is built on the production origin, not localhost
// ---------------------------------------------------------------------------

describe("production host", () => {
  it("serves initialize on https://introducing-titus.vercel.app/api/mcp", async () => {
    const res = await POST(mcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }, freshIp()));
    expect(res.status).toBe(200);
    const msg = await parseRpc(res);
    expect((msg?.result as { tools: unknown[] }).tools).toHaveLength(3);
  });
});

// ---------------------------------------------------------------------------
// 3. browse_writing
// ---------------------------------------------------------------------------

describe("browse_writing", () => {
  it("returns JSON text with themes, and no structuredContent", async () => {
    const result = await callTool("browse_writing", {}, freshIp());
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toBeUndefined();
    const parsed = JSON.parse(textOf(result)) as { themes: { id: string; articles: { id: string; title: string }[] }[] };
    expect(Array.isArray(parsed.themes)).toBe(true);
    expect(parsed.themes.length).toBeGreaterThan(0);
    expect(parsed.themes[0].articles.length).toBeGreaterThan(0);
    expect(typeof parsed.themes[0].articles[0].title).toBe("string");
  });

  it("does not call the search", async () => {
    await callTool("browse_writing", {}, freshIp());
    expect(searchMock).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 4. search_writing paging
// ---------------------------------------------------------------------------

describe("search_writing paging", () => {
  it("first page is 3 cards with a cursor and remaining count, and cards carry sections but no body", async () => {
    const ip = freshIp();
    const result = await callTool("search_writing", { topics: ["agents"] }, ip);
    expect(result.isError).toBeFalsy();
    const page = pageOf(result);
    expect(page.articles).toHaveLength(3);
    expect(page.remaining).toBe(4);
    expect(typeof page.cursor).toBe("string");
    for (const card of page.articles) {
      expect(Array.isArray(card.sections)).toBe(true);
      expect(card).not.toHaveProperty("body");
    }
    expect(page.articles[0].title).toBe(ARTICLES[0].title);
    expect(searchMock).toHaveBeenCalledTimes(1);
  });

  it("the cursor returns the next page without searching again", async () => {
    const ip = freshIp();
    const first = pageOf(await callTool("search_writing", { topics: ["agents"] }, ip));
    const second = pageOf(await callTool("search_writing", { cursor: first.cursor }, ip));

    expect(searchMock).toHaveBeenCalledTimes(1);
    expect(second.articles).toHaveLength(3);
    expect(second.articles[0].id).not.toBe(first.articles[0].id);
    expect(second.remaining).toBe(1);
    expect(second.cursor).toBeDefined();
    for (const card of second.articles) expect(card).not.toHaveProperty("body");
  });

  it("the last cursor page has no further cursor", async () => {
    const ip = freshIp();
    const first = pageOf(await callTool("search_writing", { topics: ["agents"] }, ip));
    const second = pageOf(await callTool("search_writing", { cursor: first.cursor }, ip));
    const last = pageOf(await callTool("search_writing", { cursor: second.cursor }, ip));
    expect(last.articles).toHaveLength(1);
    expect(last.remaining).toBe(0);
    expect(last.cursor).toBeUndefined();
    expect(searchMock).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// 5. Argument validation and read_article
// ---------------------------------------------------------------------------

describe("search_writing argument checks", () => {
  it("neither topics nor cursor is a tool error", async () => {
    const result = await callTool("search_writing", {}, freshIp());
    expect(result.isError).toBe(true);
    expect(searchMock).not.toHaveBeenCalled();
  });

  it("an empty topics list is a tool error", async () => {
    const result = await callTool("search_writing", { topics: [] }, freshIp());
    expect(result.isError).toBe(true);
  });

  it("a malformed cursor is a tool error", async () => {
    const result = await callTool("search_writing", { cursor: "%%%not-a-cursor" }, freshIp());
    expect(result.isError).toBe(true);
  });
});

describe("read_article", () => {
  it("an unknown id is a tool error", async () => {
    const result = await callTool("read_article", { id: "000000000000-no-such-article" }, freshIp());
    expect(result.isError).toBe(true);
  });

  it("a real Medium post id returns the body", async () => {
    const id = mediumPostId(ARTICLES[0].url) ?? ARTICLES[0].slug;
    const result = await callTool("read_article", { id }, freshIp());
    expect(result.isError).toBeFalsy();
    const article = JSON.parse(textOf(result)) as { id: string; title: string; body: string };
    expect(article.title).toBe(ARTICLES[0].title);
    expect(article.body).toBe(ARTICLES[0].body);
  });

  it("a Medium URL also works as the id", async () => {
    const result = await callTool("read_article", { id: ARTICLES[0].url }, freshIp());
    expect(result.isError).toBeFalsy();
    expect((JSON.parse(textOf(result)) as { body: string }).body).toBe(ARTICLES[0].body);
  });

  it("a section key taken from a search card returns only that section", async () => {
    const ip = freshIp();
    const page = pageOf(await callTool("search_writing", { topics: ["agents"] }, ip));
    const card = page.articles[0];
    expect(card.id).toBe(mediumPostId(ARTICLES[0].url) ?? ARTICLES[0].slug);
    const key = card.sections[0].key;

    const whole = JSON.parse(textOf(await callTool("read_article", { id: card.id }, ip))) as { body: string };
    const result = await callTool("read_article", { id: card.id, section: key }, ip);
    expect(result.isError).toBeFalsy();
    const part = JSON.parse(textOf(result)) as { body: string; heading?: string };
    expect(part.body.length).toBeGreaterThan(0);
    expect(part.body.length).toBeLessThan(whole.body.length);
    expect(part.heading).toBeDefined();
  });

  it("an unknown section name is a tool error that lists real keys", async () => {
    const id = mediumPostId(ARTICLES[0].url) ?? ARTICLES[0].slug;
    const result = await callTool("read_article", { id, section: "no such section at all" }, freshIp());
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/Pass one of these keys/);
  });
});

// ---------------------------------------------------------------------------
// 6. Rate limit: 10 new searches a minute per IP
// ---------------------------------------------------------------------------

describe("search rate limit", () => {
  const LIMIT_TEXT = /^Search limit reached; try again in \d+ (second|seconds|minute|minutes|hour|hours)\. Reading and browsing still work\.$/;

  it("the 11th new search in a minute is refused; reading, browsing and paging still work", async () => {
    const ip = freshIp();
    let firstCursor: string | undefined;
    for (let i = 0; i < 10; i++) {
      const page = pageOf(await callTool("search_writing", { topics: [`topic ${i}`] }, ip));
      if (i === 0) firstCursor = page.cursor;
    }
    expect(searchMock).toHaveBeenCalledTimes(10);

    const refused = await callTool("search_writing", { topics: ["one more"] }, ip);
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toMatch(LIMIT_TEXT);
    expect(searchMock).toHaveBeenCalledTimes(10);

    const read = await callTool("read_article", { id: mediumPostId(ARTICLES[0].url) ?? ARTICLES[0].slug }, ip);
    expect(read.isError).toBeFalsy();

    const browse = await callTool("browse_writing", {}, ip);
    expect(browse.isError).toBeFalsy();

    const paged = await callTool("search_writing", { cursor: firstCursor }, ip);
    expect(paged.isError).toBeFalsy();
    expect(pageOf(paged).articles).toHaveLength(3);
    expect(searchMock).toHaveBeenCalledTimes(10);
  });

  it("another IP is unaffected by a limited one", async () => {
    const limitedIp = freshIp();
    for (let i = 0; i < 11; i++) await callTool("search_writing", { topics: [`t${i}`] }, limitedIp);
    const other = await callTool("search_writing", { topics: ["agents"] }, freshIp());
    expect(other.isError).toBeFalsy();
  });
});

// ---------------------------------------------------------------------------
// 7. Body size cap
// ---------------------------------------------------------------------------

describe("body size", () => {
  it("a declared content-length over 16 KB is refused with 413", async () => {
    const big = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { pad: "x".repeat(17_000) } });
    const req = new NextRequest(URL_BASE, {
      method: "POST",
      body: big,
      headers: { ...headersFor(freshIp()), "content-length": String(big.length) },
    });
    const res = await POST(req);
    expect(res.status).toBe(413);
  });

  it("a chunked body with no content-length that is actually over 16 KB is refused with 413", async () => {
    const bytes = new TextEncoder().encode(
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { pad: "x".repeat(20_000) } })
    );
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    });
    const headers = headersFor(freshIp());
    const req = new NextRequest(URL_BASE, {
      method: "POST",
      body: stream,
      duplex: "half",
      headers,
    } as unknown as ConstructorParameters<typeof NextRequest>[1]);
    expect(req.headers.get("content-length")).toBeNull();
    const res = await POST(req);
    expect(res.status).toBe(413);
  });
});

// ---------------------------------------------------------------------------
// 8. GET and DELETE
// ---------------------------------------------------------------------------

describe("GET and DELETE", () => {
  it.each([
    ["GET", GET],
    ["DELETE", DELETE],
  ])("%s does not crash", async (method, handler) => {
    const req = new NextRequest(URL_BASE, { method, headers: { ...baseHeaders(freshIp()), authorization: `Bearer ${KEY}` } });
    const res = await handler(req);
    expect(res.status).toBeLessThan(500);
    await res.body?.cancel();
  });
});

// ---------------------------------------------------------------------------
// 9. Logging: no caller data, one timing line per tool call
// ---------------------------------------------------------------------------

describe("logging", () => {
  it("logs one mcp_tool line with numeric ms and results, and never the topic, cursor, or IP", async () => {
    const ip = freshIp();
    const page = pageOf(await callTool("search_writing", { topics: [SECRET] }, ip));
    expect(page.cursor).toBeDefined();

    const logged = allLogged(spies);
    expect(logged).not.toContain(SECRET);
    expect(logged).not.toContain(ip);
    expect(logged).not.toContain(page.cursor as string);
    expect(logged).not.toContain(ARTICLES[0].body.slice(0, 60));
    expect(logged).not.toContain(KEY);

    const lines = mcpToolLines(spies);
    const search = lines.find((l) => l.tool === "search_writing");
    expect(search).toBeDefined();
    expect(search?.client).toBe("tester");
    expect(typeof search?.ms).toBe("number");
    expect(typeof search?.results).toBe("number");
    expect(search).not.toHaveProperty("fallback");
  });

  it("a stage1_failed search logs the fallback and returns the unavailable error, not 'No article of mine covers this.'", async () => {
    searchReturns([], "stage1_failed");
    const result = await callTool("search_writing", { topics: ["agents"] }, freshIp());
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe("Search is unavailable right now; try browse_writing.");
    expect(textOf(result)).not.toContain("No article of mine covers this.");

    const search = mcpToolLines(spies).find((l) => l.tool === "search_writing");
    expect(search?.fallback).toBe("stage1_failed");
    expect(typeof search?.ms).toBe("number");
  });

  it("a search with nothing found says so, without an error", async () => {
    searchReturns([], "none");
    const result = await callTool("search_writing", { topics: ["underwater basketry"] }, freshIp());
    expect(result.isError).toBeFalsy();
    expect(pageOf(result).note).toBe("No article of mine covers this.");
  });

  it("logs browse_writing and read_article as tool lines too", async () => {
    await callTool("browse_writing", {}, freshIp());
    await callTool("read_article", { id: mediumPostId(ARTICLES[0].url) ?? ARTICLES[0].slug }, freshIp());
    const tools = mcpToolLines(spies).map((l) => l.tool);
    expect(tools).toEqual(expect.arrayContaining(["browse_writing", "read_article"]));
  });

  it("topics sent as a string (protocol-level rejection) leak nothing into logs", async () => {
    const ip = freshIp();
    const msg = await rpc("tools/call", { name: "search_writing", arguments: { topics: SECRET } }, ip);
    expect(msg).toBeDefined();
    expect(allLogged(spies)).not.toContain(SECRET);
    expect(allLogged(spies)).not.toContain(KEY);
    expect(allLogged(spies)).not.toContain(ip);
  });

  it("the rate-limited path leaks nothing into logs", async () => {
    const ip = freshIp();
    for (let i = 0; i < 10; i++) await callTool("search_writing", { topics: [`filler ${i}`] }, ip);
    const refused = await callTool("search_writing", { topics: [SECRET] }, ip);
    expect(textOf(refused)).toMatch(/^Search limit reached/);
    expect(allLogged(spies)).not.toContain(SECRET);
    expect(allLogged(spies)).not.toContain(KEY);
    expect(allLogged(spies)).not.toContain(ip);
    const limitedLine = mcpToolLines(spies).find((l) => l.limited === true);
    expect(limitedLine).toBeDefined();
  });

  it("a malformed cursor containing the secret leaks nothing into logs", async () => {
    const result = await callTool("search_writing", { cursor: SECRET }, freshIp());
    expect(result.isError).toBe(true);
    expect(allLogged(spies)).not.toContain(SECRET);
    expect(allLogged(spies)).not.toContain(KEY);
  });

  it("read_article with a secret id leaks nothing into logs", async () => {
    const result = await callTool("read_article", { id: SECRET }, freshIp());
    expect(result.isError).toBe(true);
    expect(allLogged(spies)).not.toContain(SECRET);
    expect(allLogged(spies)).not.toContain(KEY);
  });
});

// ---------------------------------------------------------------------------
// 10. Static checks on the route source
// ---------------------------------------------------------------------------

describe("route source", () => {
  // Comments are stripped first: the header explains what is absent (no checkOrigin, no CORS), which is not code.
  const source = readFileSync(join(__dirname, "route.ts"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");

  it("does not opt into the edge runtime", () => {
    expect(source).not.toMatch(/runtime\s*=\s*["']edge["']/);
  });

  it("has no origin check", () => {
    expect(source).not.toMatch(/checkOrigin/);
  });

  it("sets no Access-Control headers", () => {
    expect(source).not.toMatch(/Access-Control/i);
  });
});

// ---------------------------------------------------------------------------
// 11. Private: every call needs a key from MCP_API_KEYS (lib/mcp-auth.ts)
// ---------------------------------------------------------------------------

const PRIVATE_JSON = JSON.stringify({ error: "This MCP server is private. Write to tituslhy@gmail.com for a key." });
const CHALLENGE = 'Bearer realm="titus-writing"';
const INIT = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } },
};

/** A POST carrying exactly these headers. */
const rawPost = (body: unknown, headers: Record<string, string>) =>
  new NextRequest(URL_BASE, { method: "POST", body: JSON.stringify(body), headers });

const toolCallBody = (name: string, args: Record<string, unknown>) => ({
  jsonrpc: "2.0",
  id: 7,
  method: "tools/call",
  params: { name, arguments: args },
});

/** A body stream that reports each pull, so a test can see whether the route read it. */
function observedBody(onPull: () => void, bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        onPull();
        controller.enqueue(bytes);
        controller.close();
      },
    },
    { highWaterMark: 0 }
  );
}

describe("private: a key is required", () => {
  it("no Authorization header is a 401 with the exact body and challenge", async () => {
    const res = await POST(rawPost(INIT, baseHeaders(freshIp())));
    expect(res.status).toBe(401);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(await res.text()).toBe(PRIVATE_JSON);
    expect(res.headers.get("www-authenticate")).toBe(CHALLENGE);
  });

  it.each([
    ["a wrong key", `Bearer ${"c".repeat(40)}`],
    ["a prefix of the real key", `Bearer ${KEY.slice(0, 39)}`],
    ["the real key plus extra characters", `Bearer ${KEY}extra`],
    ["an empty token", "Bearer "],
  ])("%s is a 401", async (_label, authorization) => {
    const res = await POST(rawPost(INIT, { ...baseHeaders(freshIp()), authorization }));
    expect(res.status).toBe(401);
    expect(await res.text()).toBe(PRIVATE_JSON);
  });

  it("the right key lets initialize and tools/list through, with the three tools", async () => {
    const ip = freshIp();
    const init = await POST(rawPost(INIT, headersFor(ip)));
    expect(init.status).toBe(200);
    expect((await parseRpc(init))?.result).toBeDefined();

    const list = await rpc("tools/list", {}, ip);
    const names = (list?.result as { tools: { name: string }[] }).tools.map((t) => t.name).sort();
    expect(names).toEqual(["browse_writing", "read_article", "search_writing"]);
  });

  it("with MCP_API_KEYS unset, a request presenting a key is still a 401", async () => {
    delete process.env.MCP_API_KEYS;
    const res = await POST(rawPost(INIT, { ...baseHeaders(freshIp()), authorization: `Bearer ${KEY}`, "x-api-key": KEY }));
    expect(res.status).toBe(401);
  });

  it("with only malformed entries configured, every presented key is a 401", async () => {
    process.env.MCP_API_KEYS = `tester=${"a".repeat(31)},no-equals-${OTHER_KEY},Bad Name=${OTHER_KEY}`;
    for (const key of ["a".repeat(31), OTHER_KEY, KEY]) {
      const res = await POST(rawPost(INIT, headersFor(freshIp(), key)));
      expect(res.status).toBe(401);
    }
  });

  it("malformed entries mixed with a valid one: the valid key works, the malformed keys do not", async () => {
    process.env.MCP_API_KEYS = `Bad Name=${OTHER_KEY},short=abc,tester=${KEY}`;
    expect((await POST(rawPost(INIT, headersFor(freshIp(), KEY)))).status).toBe(200);
    expect((await POST(rawPost(INIT, headersFor(freshIp(), OTHER_KEY)))).status).toBe(401);
    expect((await POST(rawPost(INIT, headersFor(freshIp(), "abc")))).status).toBe(401);
  });

  it("with two keys configured, each works and its tool line carries that key's own name", async () => {
    process.env.MCP_API_KEYS = `alice=${KEY},bob=${OTHER_KEY}`;
    await callTool("browse_writing", {}, freshIp(), KEY);
    await callTool("browse_writing", {}, freshIp(), OTHER_KEY);
    expect(mcpToolLines(spies).map((l) => l.client)).toEqual(["alice", "bob"]);
  });

  it("GET and DELETE with no key are 401, not 405", async () => {
    for (const [method, handler] of [
      ["GET", GET],
      ["DELETE", DELETE],
    ] as const) {
      const req = new NextRequest(URL_BASE, { method, headers: { accept: "application/json, text/event-stream", "x-forwarded-for": freshIp() } });
      const res = await handler(req);
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toBe(CHALLENGE);
      await res.body?.cancel();
    }
  });

  it("GET with the key is 405, so the key check runs before the handler", async () => {
    const req = new NextRequest(URL_BASE, { method: "GET", headers: { ...baseHeaders(freshIp()), authorization: `Bearer ${KEY}` } });
    const res = await GET(req);
    expect(res.status).toBe(405);
    await res.body?.cancel();
  });

  it("an unauthenticated body over 16 KB is a 401, not a 413", async () => {
    const big = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { pad: "x".repeat(17_000) } });
    const req = new NextRequest(URL_BASE, {
      method: "POST",
      body: big,
      headers: { ...baseHeaders(freshIp()), "content-length": String(big.length) },
    });
    const res = await POST(req);
    expect(res.status).toBe(401);
  });

  it("an authenticated body over 16 KB is still a 413", async () => {
    const big = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { pad: "x".repeat(17_000) } });
    const req = new NextRequest(URL_BASE, {
      method: "POST",
      body: big,
      headers: { ...headersFor(freshIp()), "content-length": String(big.length) },
    });
    const res = await POST(req);
    expect(res.status).toBe(413);
  });

  it("an unauthenticated request never reads its body, while an authenticated one does", async () => {
    const bytes = new TextEncoder().encode(JSON.stringify(INIT));
    const refusedPull = jest.fn();
    const refusedReq = new NextRequest(URL_BASE, {
      method: "POST",
      body: observedBody(refusedPull, bytes),
      duplex: "half",
      headers: baseHeaders(freshIp()),
    } as unknown as ConstructorParameters<typeof NextRequest>[1]);
    expect((await POST(refusedReq)).status).toBe(401);
    expect(refusedPull).not.toHaveBeenCalled();

    // Control: the same stream, authenticated, is read.
    const allowedPull = jest.fn();
    const allowedReq = new NextRequest(URL_BASE, {
      method: "POST",
      body: observedBody(allowedPull, bytes),
      duplex: "half",
      headers: headersFor(freshIp()),
    } as unknown as ConstructorParameters<typeof NextRequest>[1]);
    expect((await POST(allowedReq)).status).toBe(200);
    expect(allowedPull).toHaveBeenCalled();
  });

  it("an unauthenticated search never reaches the search", async () => {
    const res = await POST(rawPost(toolCallBody("search_writing", { topics: ["agents"] }), baseHeaders(freshIp())));
    expect(res.status).toBe(401);
    expect(searchMock).not.toHaveBeenCalled();
  });

  it("a refused call logs exactly one line, {event:'mcp_auth_refused'}, with no token, key or IP", async () => {
    const ip = freshIp();
    const presented = "c".repeat(40) + "-presented";
    expect((await POST(rawPost(INIT, headersFor(ip, presented)))).status).toBe(401);

    const calls = CONSOLE_METHODS.flatMap((m) => spies[m].mock.calls) as unknown[][];
    expect(calls).toHaveLength(1);
    const line = calls[0][0] as string;
    expect(JSON.parse(line)).toEqual({ event: "mcp_auth_refused" });
    expect(line).not.toContain(presented);
    expect(line).not.toContain(KEY);
    expect(line).not.toContain(ip);
  });

  it("an authenticated tool line names the client, and no token, key or IP reaches any console method", async () => {
    const ip = freshIp();
    await callTool("search_writing", { topics: ["agents"] }, ip);
    const search = mcpToolLines(spies).find((l) => l.tool === "search_writing");
    expect(search?.client).toBe("tester");
    expect(allLogged(spies)).not.toContain(KEY);
    expect(allLogged(spies)).not.toContain(ip);
  });

  it("a search refused by the per-minute limit still says so, and its line has limited and client", async () => {
    const ip = freshIp();
    for (let i = 0; i < 10; i++) await callTool("search_writing", { topics: [`limit ${i}`] }, ip);
    const refused = await callTool("search_writing", { topics: ["one more"] }, ip);
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toMatch(/^Search limit reached/);

    const searches = mcpToolLines(spies).filter((l) => l.tool === "search_writing");
    expect(searches[searches.length - 1]).toMatchObject({ limited: true, client: "tester" });
  });
});
