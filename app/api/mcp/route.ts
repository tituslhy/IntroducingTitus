import { createMcpHandler } from "mcp-handler";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import type { NextRequest } from "next/server";
import { z } from "zod4";
import { createRateLimiter, getClientIp } from "@/lib/api-guards";
import { SITE_URL } from "@/lib/content";
import { authenticate, refusal } from "@/lib/mcp-auth";
import {
  browseWriting,
  nextWritingPage,
  parseTopics,
  readArticle,
  searchWritingPage,
  type McpError,
} from "@/lib/mcp-writing";
import { CURRENT_ROLE, NAME, SIGN_OFF_TITLE } from "@/lib/profile";
import type { SearchFallback } from "@/lib/writing-search";

// ---------------------------------------------------------------------------
// /api/mcp: my Medium articles as an MCP server (Streamable HTTP, stateless).
// PRIVATE: every call, every method, needs `Authorization: Bearer <key>` from the
// MCP_API_KEYS list (lib/mcp-auth.ts); with none configured, every call is refused.
// Three read-only tools: search_writing, read_article, browse_writing. No chat,
// no OpenAI call: the caller's own model does the thinking. Search is Ask
// Titus's (lib/writing-search.ts + mergeByTopic), so a fix in one is a fix in
// both. Design: docs/superpowers/specs/2026-11-30-mcp-writing-server-design.md.
//
// Guards: the key check runs first, before the body is read; bodies over 16 KB are refused before parsing; only *new searches* (they
// spend Jev credit) are limited here, 10 a minute and 300 a day per IP. The binding
// limit for everything else is the Vercel Firewall rule on /api (20 a minute per IP).
// No checkOrigin and no CORS: MCP clients call from servers and desktops, not from
// this site's pages.
//
// Logging: one JSON line per tool call: the key's name, timing and counts. A refused call logs
// only {"event":"mcp_auth_refused"}. NEVER a presented token or key, the topics,
// cursors, requested ids, article text or IPs: a stranger's search terms can carry
// private context. The handler's own verbose logging, onEvent and telemetry stay off
// for the same reason (they carry tool arguments and results).
// ---------------------------------------------------------------------------

export const maxDuration = 30;

const MAX_BODY_BYTES = 16 * 1024;

// Module scope: they must outlive a request.
const searchPerMinute = createRateLimiter(60_000, 10);
const searchPerDay = createRateLimiter(24 * 60 * 60_000, 300);

const SERVER_INSTRUCTIONS =
  `These are the technical articles of ${NAME.preferred}, ${SIGN_OFF_TITLE} in ${CURRENT_ROLE.location}, ` +
  `on building production AI systems. Search or browse first, then read what you need. ` +
  `For a broad or goal-shaped question, don't search the question as written: the articles that answer it rarely ` +
  `use its words. Break it into the concrete concerns behind it and search those, up to 3 topics a call (for ` +
  `"How would you design production-ready agents?": "query routing", "agent memory", "testing agents"; search again ` +
  `for others, like "LLM gateways"), or call browse_writing first and pick from the map. ` +
  `When you use an article, cite its title and link its Medium URL. More at ${SITE_URL}.`;

// Loose on purpose: lib/mcp-writing.ts validates and answers with a readable tool error, where the
// SDK's own schema check would answer with a protocol error.
const searchInput = z.object({
  topics: z
    .array(z.string())
    .optional()
    .describe(
      "1 to 3 topics to search for, each a short standalone phrase about one concrete idea. Never a broad question " +
        'copied whole: split "production-ready agents" into "query routing", "agent memory", "testing agents". ' +
        "Omit when you pass a cursor."
    ),
  cursor: z
    .string()
    .optional()
    .describe("The cursor from a previous search_writing result, to get the next 3 articles. When present, topics are ignored."),
});
const readInput = z.object({
  id: z.string().describe("The article id from search_writing or browse_writing. A Medium URL or slug also works."),
  section: z
    .string()
    .optional()
    .describe("Optional. A key from the article's `sections` list, to get just that section instead of the whole article."),
});
const browseInput = z.object({});

type Payload = object | McpError;

const asResult = (payload: Payload): CallToolResult =>
  "error" in payload
    ? { content: [{ type: "text", text: payload.error }], isError: true }
    : { content: [{ type: "text", text: JSON.stringify(payload) }] };

type LogLine = { tool: string; client: string; ms: number; results: number; remaining?: number; fallback?: SearchFallback; limited?: boolean };
const log = (line: LogLine) => console.log(JSON.stringify({ event: "mcp_tool", ...line }));

/** "40 seconds", "5 minutes", "3 hours". */
function inWords(seconds: number): string {
  if (seconds < 60) return `${seconds} second${seconds === 1 ? "" : "s"}`;
  if (seconds < 3600) {
    const m = Math.ceil(seconds / 60);
    return `${m} minute${m === 1 ? "" : "s"}`;
  }
  const h = Math.ceil(seconds / 3600);
  return `${h} hour${h === 1 ? "" : "s"}`;
}

/** The count of articles in a payload, for the log line. */
const countOf = (payload: Payload): number => {
  if ("error" in payload) return 0;
  if ("articles" in payload && Array.isArray(payload.articles)) return payload.articles.length;
  if ("themes" in payload && Array.isArray(payload.themes)) return payload.themes.length;
  return "body" in payload ? 1 : 0;
};
const remainingOf = (payload: Payload): number | undefined =>
  "remaining" in payload && typeof payload.remaining === "number" ? payload.remaining : undefined;

// A failure ranks worse than a fallback that still found something.
const FALLBACK_ORDER: SearchFallback[] = ["stage1_failed", "stage2_failed", "single"];

function registerTools(server: McpServer, ip: string, client: string, signal: AbortSignal) {
  const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

  server.registerTool(
    "search_writing",
    {
      title: "Search my writing",
      description:
        "Find Titus Lim's Medium articles on up to 3 topics, best matches first, 3 at a time. " +
        "Each topic names one concrete concern. For a broad question, split it into the concerns behind it rather " +
        "than passing it whole (the articles rarely use its words), or call browse_writing first. " +
        "Each article comes as a card: id, title, Medium URL, date, summary, keywords, outline, the section keys " +
        "you can pass to read_article, and per-section notes when available. Cards carry no article text: " +
        "call read_article to read. If more articles matched, the result has a `cursor` and a `remaining` count: " +
        "call search_writing again with only that cursor for the next 3 (paging is free and never searches again). " +
        "An empty result with a note means nothing covers the topic; an error saying search is unavailable means " +
        "try browse_writing instead. When you use an article, cite its title and link its Medium URL.",
      inputSchema: searchInput,
      annotations: readOnly,
    },
    async ({ topics, cursor }) => {
      const started = Date.now();
      const done = (payload: Payload, extra: Partial<LogLine> = {}) => {
        log({ tool: "search_writing", client, ms: Date.now() - started, results: countOf(payload), remaining: remainingOf(payload), ...extra });
        return asResult(payload);
      };

      // A cursor pages through a search already paid for: no Jev, no in-app limit.
      if (typeof cursor === "string" && cursor !== "") return done(nextWritingPage(cursor));

      const parsed = parseTopics(topics ?? []);
      if (!parsed) return done({ error: "Give 1 to 3 topics to search for, or a cursor from a previous search." });

      // Minute first, and stop there: the limiter records every call it lets through, so checking the day's
      // budget for a call the minute limiter refused would spend a daily slot on nothing.
      const minute = searchPerMinute(ip);
      const blocked = minute.limited ? minute : searchPerDay(ip);
      if (blocked.limited) {
        return done(
          { error: `Search limit reached; try again in ${inWords(blocked.retryAfterSeconds)}. Reading and browsing still work.` },
          { limited: true }
        );
      }

      const fallbacks: SearchFallback[] = [];
      const page = await searchWritingPage(parsed, { signal, onTrace: (t) => fallbacks.push(t.fallback) });
      const fallback = FALLBACK_ORDER.find((f) => fallbacks.includes(f));
      return done(page, fallback ? { fallback } : {});
    }
  );

  server.registerTool(
    "read_article",
    {
      title: "Read one of my articles",
      description:
        "Read one of Titus Lim's articles by id (from search_writing or browse_writing; a Medium URL or slug also works). " +
        "Returns the full Markdown text in one call. For a long article, pass `section` with a key from the " +
        "`sections` list to get just that part. Cite the article's title and link its Medium URL.",
      inputSchema: readInput,
      annotations: readOnly,
    },
    ({ id, section }) => {
      const started = Date.now();
      const payload = readArticle(id, section);
      log({ tool: "read_article", client, ms: Date.now() - started, results: countOf(payload) });
      return asResult(payload);
    }
  );

  server.registerTool(
    "browse_writing",
    {
      title: "Browse my writing by theme",
      description:
        "List all of Titus Lim's articles grouped by theme, newest first: id, title, date and a one-sentence summary each. " +
        "One call returns the whole map, so use it for broad questions or when search is unavailable, then read_article " +
        "on what you want. Cite the article's title and link its Medium URL.",
      inputSchema: browseInput,
      annotations: readOnly,
    },
    () => {
      const started = Date.now();
      const payload = browseWriting();
      log({ tool: "browse_writing", client, ms: Date.now() - started, results: payload.themes.reduce((n, t) => n + t.articles.length, 0) });
      return asResult(payload);
    }
  );
}

const tooLarge = () =>
  new Response(JSON.stringify({ error: "Request body too large (16 KB limit)." }), {
    status: 413,
    headers: { "content-type": "application/json" },
  });

async function serve(req: NextRequest): Promise<Response> {
  // First, before anything is read: no key, a wrong key and no configured keys all get the same 401.
  const client = authenticate(req.headers.get("authorization"));
  if (client === null) {
    console.log(JSON.stringify({ event: "mcp_auth_refused" }));
    return refusal();
  }

  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) return tooLarge();

  // Read the body ourselves, in chunks, so a chunked one (no content-length) is capped as it arrives rather
  // than after it is all in memory; then hand the handler a fresh Request.
  let forwarded: Request = req;
  if (req.method !== "GET" && req.method !== "HEAD") {
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = req.body?.getReader();
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        return tooLarge();
      }
      chunks.push(value);
    }
    const body = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      body.set(chunk, offset);
      offset += chunk.byteLength;
    }
    forwarded = new Request(req.url, { method: req.method, headers: req.headers, body });
  }

  // Stateless, so a handler per request is cheap, and it lets the tools see this caller's IP.
  const ip = getClientIp(req);
  const handler = createMcpHandler((server) => registerTools(server, ip, client, req.signal), {
    serverInfo: { name: "titus-writing", version: "1.0.0" },
    instructions: SERVER_INSTRUCTIONS,
    telemetry: false,
    // Tools only, no subscriptions: refuse them rather than hold a function open for each.
    maxSubscriptions: 0,
  });
  return handler(forwarded);
}

export { serve as GET, serve as POST, serve as DELETE };
