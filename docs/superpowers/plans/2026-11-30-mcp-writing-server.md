# MCP server for my writing: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **This repo's rule (CLAUDE.md):** all test writing goes to the `unit-test-writer` agent, never the main thread. Each
> task's "Tests" step lists the cases to hand it; skip it only for styling-only changes.

**Goal:** Serve my Medium articles over MCP at `/api/mcp` (three read-only tools), make it discoverable (Writing
masthead, colophon section, `/llms.txt`), box it on the colophon diagram, and mention it in the tour.

**Architecture:** Pure tool logic in `lib/mcp-writing.ts` (no Next.js imports, all inputs injectable for tests), a
thin route `app/api/mcp/route.ts` built with Vercel's `mcp-handler` (Streamable HTTP, stateless) that registers the
tools, applies the search rate limit and logs. Search reuses `searchMyWriting` and `mergeByTopic` unchanged.

**Tech stack:** Next.js 16 App Router (Node runtime), TypeScript, `mcp-handler` 2.x + `@modelcontextprotocol/server`
2.x, Jest (jsdom default; `@jest-environment node` docblock for route tests, as in `app/api/fit/route.test.ts`).

**Spec:** `docs/superpowers/specs/2026-11-30-mcp-writing-server-design.md`. Read it first; it holds the why, the
anti-goals and the exact copy. This plan only adds file layout, names and task order.

## Global constraints

- **Consult your advisor** before starting each task, whenever the plan or spec is ambiguous or two rules pull
  against each other, when a library API differs from what the plan assumes, and before declaring the work done.
  If the advisor can't settle it and the answer would change what gets built, message `brainstomer` instead of guessing.
- Branch `feat/mcp-server`. Never merge; finish with a PR to `main`.
- Never upgrade the app's own `zod` (3.25.76). If MCP tool schemas need Zod 4, add `"zod4": "npm:zod@^4.2.0"` and
  import it only in `app/api/mcp/route.ts`.
- Never `runtime = 'edge'`. `export const maxDuration = 30` on the MCP route.
- Never log topics, cursors, requested ids, article text, or IPs. Log line shape: `{ event: "mcp_tool", tool, ms,
  results, remaining?, fallback?, limited? }`.
- No `checkOrigin` and no CORS headers on `/api/mcp`.
- Don't change Ask Titus's behaviour: `lib/copilot-tools.ts`, `prompts/`, `/api/chat` stay as they are except a pure
  extraction that keeps every existing test green untouched.
- Article id = `mediumPostId(article.url) ?? article.slug` (as `renderWritingTree` does).
- Site URL for copy: `https://introducing-titus.vercel.app/api/mcp`. MCP server name: `titus-writing`.
- Copy rules (CLAUDE.md): first person, plain, no emoji, no exclamation marks; phones wrap, never truncate.
- Don't change Titus's Vercel Firewall rule. Rate limit numbers: new searches 10/minute and 300/day per IP.

## Review focus

1. **Outage vs nothing written:** a search where Jev failed (`fallback: "stage1_failed"`) must return the tool error
   "Search is unavailable right now; try browse_writing.", never "No article of mine covers this." (Task 2 test.)
2. **Hostile or stale cursor:** tampered base64, wrong version, an index out of range, NaN/out-of-range scores, ids
   no longer in the corpus, 1,000 entries. Expect a clean tool error or the unknown ids silently dropped, never a 500.
   (Task 1 test.)
3. **Sloppy section names from another model:** "Getting started" for key "Getting started (2)", a heading with a
   non-breaking space, wrong case. Expect the forgiving match in the spec, and an error listing valid keys otherwise.
   (Task 2 test.)
4. **An MCP client that does the full handshake:** `initialize` → `notifications/initialized` → `tools/list` →
   `tools/call` over plain JSON-RPC POSTs, with no session id carried between them (stateless). Must work end to end.
   (Task 3 test.)
5. **Search terms leaking into logs:** spy on `console.log`/`warn`/`error` during a search and assert no topic string
   appears. (Task 3 test.)

---

### Task 1: Dependencies and the cursor

**Files:**
- Modify: `package.json`, `package-lock.json`
- Create: `lib/mcp-cursor.ts`, `lib/mcp-cursor.test.ts`

**Interfaces (produces):**
```ts
export type CursorEntry = { id: string; topic: string; relevance: number; score: number | null };
export const MAX_CURSOR_ENTRIES = 30;
export function encodeCursor(entries: CursorEntry[]): string | undefined; // undefined when entries is empty
export function decodeCursor(cursor: string, isArticle: (id: string) => boolean): CursorEntry[] | null; // null = malformed
```
Wire format (spec): base64url of `{ "v": 1, "t": [topics], "r": [[id, topicIndex, relevance, score], ...] }`,
numbers rounded to 3 decimals, at most `MAX_CURSOR_ENTRIES` entries (extra dropped at encode).

- [ ] **Step 1:** Check peer deps: `npm view mcp-handler@2 peerDependencies dependencies` and
  `npm view @modelcontextprotocol/server@2 peerDependencies dependencies`. Install `mcp-handler@^2`
  and `@modelcontextprotocol/server@^2` (exact versions are your call). If either demands the app's `zod` be 4 as a
  peer, or `next`/`react` versions the app doesn't have: **stop and message `brainstomer`** before going further.
- [ ] **Step 2:** `npm run build` still passes with the new deps installed and unused.
- [ ] **Step 3 (tests, via unit-test-writer):** round-trip keeps order, topics and numbers (to 3 dp); empty → `undefined`;
  31 entries → 30 kept; `decodeCursor` returns `null` for: non-base64url, non-JSON, `v !== 1`, `t` not an array of
  strings, an `r` row of the wrong length, a topic index out of range, relevance outside 0–1, a non-finite score, a
  cursor over 30 rows; ids failing `isArticle` are dropped (not null). A three-topic, 30-entry cursor with 300-char
  topics encodes under 8 KB.
- [ ] **Step 4:** Implement `lib/mcp-cursor.ts`. Run `npx jest lib/mcp-cursor.test.ts` → PASS.
- [ ] **Step 5:** Commit `feat(mcp): cursor for paging a search without asking Jev again`.

### Task 2: Tool logic

**Files:**
- Create: `lib/mcp-writing.ts`, `lib/mcp-writing.test.ts`

**Interfaces:**
- Consumes: Task 1; `searchMyWriting`, `FoundArticle`, `SearchTrace` (lib/writing-search.ts), `mergeByTopic`
  (lib/copilot-tools.ts), `ARTICLES`, `Article` (lib/articles.ts), `mediumPostId`, `articleIdOf`, `articleByUrl`
  (lib/citation-ledger.ts), `splitSections`, `normalizeHeading` (lib/article-sections.ts), themes from
  `content/article-themes.json` (type `Themes`, lib/writing-tree.ts), `PAGE_SIZE` (lib/writing-search.ts).
- Produces:
```ts
export type McpError = { error: string };          // the route turns this into an MCP tool error (isError: true)
export type SectionRef = { key: string; heading: string };
export type ArticleCard = { id: string; title: string; url: string; published: string; coAuthors?: string[];
  summary: string; keywords: string[]; outline: string[]; sections: SectionRef[]; sectionNotes?: Record<string, string>;
  topic: string; relevance: number; score: number | null };
export type SearchPage = { articles: ArticleCard[]; remaining: number; cursor?: string; note?: string };
export type SearchDeps = { search?: typeof searchMyWriting; catalog?: readonly Article[];
  onTrace?: (t: SearchTrace) => void; signal?: AbortSignal };
export function parseTopics(raw: unknown): string[] | null;               // same rules as parseSearchWritingArgs
export async function searchWritingPage(topics: string[], deps?: SearchDeps): Promise<SearchPage | McpError>;
export function nextWritingPage(cursor: string, deps?: { catalog?: readonly Article[] }): SearchPage | McpError;
export function readArticle(idOrUrl: string, section?: string, catalog?: readonly Article[]):
  { id: string; title: string; url: string; published: string; coAuthors?: string[]; words: number;
    outline: string[]; sections: SectionRef[]; heading?: string; body: string } | McpError;
export function browseWriting(catalog?: readonly Article[], themes?: Themes):
  { themes: { id: string; name: string; description: string;
              articles: { id: string; title: string; published: string; summary: string }[] }[] };
export const SEARCH_UNAVAILABLE = "Search is unavailable right now; try browse_writing.";
export const NOTHING_FOUND = "No article of mine covers this.";
export const BAD_CURSOR = "That cursor isn't valid; run a new search.";
```
Notes: `published` = `publishedAt.slice(0, 10)`. Search runs topics in parallel, merges with `mergeByTopic`, returns
the first `PAGE_SIZE`, encodes the rest (cap 30) as the cursor. A page past the first comes from the cursor only.
`readArticle` accepts a post id, a Medium URL or a slug; `section` matches an exact key first, then by
`normalizeHeading` on both sides, then a key whose base (without a " (n)" suffix) matches; else an `McpError` listing
up to 20 valid keys. `browseWriting` mirrors `renderWritingTree`: themes in file order, empty ones skipped, newest
first. If `mergeByTopic` must move out of `lib/copilot-tools.ts` to avoid importing Ask Titus's tool registry into
the route, move it to `lib/writing-merge.ts` and re-export it from `copilot-tools.ts` so nothing else changes.

- [ ] **Step 1 (tests, via unit-test-writer)**, with an injected `search` stub and a small fake catalog:
  - `parseTopics`: trims, drops blanks, dedupes case-insensitively, caps 300 chars, rejects 0 or >3, rejects non-strings.
  - Search: 7 merged results → 3 articles, `remaining: 4`, a cursor; `nextWritingPage(cursor)` → the next 3 and a
    cursor, then the last 1 and no cursor; the stub is called once per topic and **never** by `nextWritingPage`.
  - Two topics finding the same article → it appears once with the first topic.
  - Every trace `fallback: "stage1_failed"` and no results → `{ error: SEARCH_UNAVAILABLE }`; genuinely empty →
    `{ articles: [], remaining: 0, note: NOTHING_FOUND }` (Review focus 1).
  - Cards carry no `body`; `sections` keys equal `splitSections(body)` keys.
  - `readArticle` by post id, by Medium URL, by slug; unknown → error; section by exact key, by NBSP/case variant, by
    suffix-less base; unknown section → error that lists valid keys (Review focus 3).
  - `browseWriting` over the real `content/article-themes.json` and corpus: theme order and membership match
    `renderWritingTree`'s output; every article appears under each of its themes.
- [ ] **Step 2:** Implement. `npx jest lib/mcp-writing.test.ts` → PASS, and `npx jest lib/copilot-tools.test.ts` still
  PASS unchanged.
- [ ] **Step 3:** Commit `feat(mcp): search, read and browse my writing for MCP clients`.

### Task 3: The route

**Files:**
- Create: `app/api/mcp/route.ts`, `app/api/mcp/route.test.ts`

**Interfaces:**
- Consumes: Task 2; `getClientIp`, `createRateLimiter` (lib/api-guards.ts); `createMcpHandler` from `mcp-handler`.
- Produces: `GET`, `POST` (and `DELETE` if the handler wants it) exports; `export const maxDuration = 30`.

Behaviour: register `search_writing` (input `{ topics?: string[]; cursor?: string }`; cursor wins when present;
neither → tool error), `read_article` (`{ id: string; section?: string }`), `browse_writing` (`{}`). Results as one
`text` block of JSON (add `structuredContent` too if the SDK makes it simple); `McpError` → `isError: true` with the
message. Server `instructions` and tool descriptions per the spec (written for another agent; cite title + Medium
URL; `browse_writing` gives the whole map in one call; pass a `key` from `sections` to `read_article`). Guards before
the handler: body over 16 KB → 413. Search limiters `createRateLimiter(60_000, 10)` and
`createRateLimiter(24 * 60 * 60_000, 300)` apply only to `search_writing` calls with topics; limited → tool error
"Search limit reached; try again in N seconds. Reading and browsing still work." One log line per tool call (Global
constraints). Find the handler's exact API in `node_modules/mcp-handler/README.md`; serve at `/api/mcp`
(`basePath`/route config as that README says), stateless Streamable HTTP.

- [ ] **Step 1 (tests, via unit-test-writer)**, `@jest-environment node`, `searchMyWriting` mocked:
  - Handshake (Review focus 4): POST `initialize` → result names server `titus-writing`; `tools/list` → exactly the
    three tools; `tools/call browse_writing` → JSON with themes. Each request is independent (no session header reused).
  - `search_writing` with topics → page + cursor; with the cursor → next page, search mock not called again.
  - Neither topics nor cursor → `isError`. Unknown article id → `isError`.
  - The 11th search in a minute from one IP → `isError` with "Search limit reached"; a `read_article` right after
    still works.
  - Body > 16 KB → 413.
  - Logs (Review focus 5): run a search with topic "secret-topic-xyz"; no `console.*` call contains it; a
    `{ event: "mcp_tool", tool: "search_writing" }` line is logged.
- [ ] **Step 2:** Implement. `npx jest app/api/mcp` → PASS.
- [ ] **Step 3:** Smoke test: `npm run dev`, then
  `npx @modelcontextprotocol/inspector --cli http://localhost:3000/api/mcp --transport http --method tools/list`
  (check `--help` if flags differ) → three tools; call `browse_writing` and `read_article` on one id. Search may fail
  locally without `TYPESAFE_API_KEY`: expect the `SEARCH_UNAVAILABLE` tool error, not a crash.
- [ ] **Step 4:** Commit `feat(mcp): /api/mcp, an MCP server for my writing (Streamable HTTP)`.

### Task 4: `/llms.txt`

**Files:**
- Create: `app/llms.txt/route.ts`, `app/llms.txt/route.test.ts`

Static (`export const dynamic = "force-static"`), `text/plain; charset=utf-8`. Content per spec: `# Titus Lim`, a
one-line `>` summary (role from `SIGN_OFF_TITLE` in lib/profile.ts, not hard-coded), a paragraph pointing agents at
the MCP URL, `## Articles` grouped by theme (`### Theme name`, then `- [Title](Medium URL)` newest first), `## Site`
with the six pages and the colophon as absolute URLs (`SITE_URL` from lib/content.ts).

- [ ] **Step 1 (tests, via unit-test-writer):** starts with `# Titus Lim`; contains the MCP URL; every corpus article
  URL appears at least once; theme headings in themes-file order; site links absolute.
- [ ] **Step 2:** Implement; `npx jest app/llms.txt` → PASS; `npm run build` lists `/llms.txt` as static.
- [ ] **Step 3:** Commit `feat(mcp): /llms.txt points agents at my writing and the MCP server`.

### Task 5: Discovery on the page (masthead + colophon section)

**Files:**
- Modify: `components/writing/WritingPaper.tsx` (nameplate right column, after the "Ask what to read first" `AskPill`,
  ~line 198), `components/writing/WritingPaper.test.tsx`
- Modify: `app/colophon/page.tsx` (new `Section` after "Recruiter mode", before "How it's tested"; one line each added
  to "Stack" and "What it won't do"), `app/colophon/page.test.tsx`

Copy (exact): masthead link text **"On the wire: plug this paper into your agent →"** → `/colophon#mcp`. Section
title **"Plug my writing into your agent"**, wrapped so `id="mcp"` is a stable anchor (give `Section` an optional
`id` prop or wrap it; don't rely on `colophon-NN`). Section body per the spec's Discovery bullets: says "MCP" and
"Model Context Protocol" once; the full URL with a copy button (reuse an existing copy-to-clipboard pattern if the
site has one, e.g. grep for `clipboard`); the three tools one line each; two sentences on how it works (Jev ranks,
three at a time; your model asks for more and does the thinking, on your tokens); setup one-liners:
`claude mcp add --transport http titus-writing https://introducing-titus.vercel.app/api/mcp` and
`{"mcpServers":{"titus-writing":{"url":"https://introducing-titus.vercel.app/api/mcp"}}}`; "About 20 requests a
minute in all, and 10 new searches a minute"; "Search terms aren't logged, only timing and counts." Code lines wrap on
a 360 px phone (no sideways scroll).

- [ ] **Step 1 (tests, via unit-test-writer):** masthead link text and href; colophon has an element with `id="mcp"`,
  the heading, the URL, both setup lines, the words "MCP" and "Model Context Protocol"; "Stack" mentions
  `mcp-handler`; section order is Recruiter mode → Plug my writing… → How it's tested.
- [ ] **Step 2:** Implement; `npx jest components/writing app/colophon` → PASS.
- [ ] **Step 3:** Commit `feat(mcp): the paper's masthead and the colophon say how to plug my writing into your agent`.

### Task 6: The diagram boxes the MCP server

**Files:**
- Modify: `components/colophon/ReplyDiagram.tsx`, `components/colophon/ReplyDiagram.test.tsx`

Add `'agent' | 'mcp'` to `DiagramKey`. In **both** SVGs: dashed `Box` "your agent" (sub "Claude, Cursor, …") → dashed
`Box` "MCP server" (sub "/api/mcp · 3 tools"), an arrow from "MCP server" into the existing "Jev filter" box, and a
short note "read · browse: straight from the corpus". With `state` set, these keys render idle; they are never in
`pickable` or `measured`. Update the `description` (aria-label) and the doc comment to mention the MCP way in. No
overlap with existing boxes or labels; grow a viewBox rather than crowd. Check the desktop (≥760 px) and mobile
layouts visually in the browser (`npm run dev`, `/colophon`, and the Try it stage replay).

- [ ] **Step 1 (tests, via unit-test-writer):** both SVGs contain "MCP server" and "your agent"; with a `state` that
  marks every other key `lit`, the `agent`/`mcp` boxes render with idle opacity; aria-label mentions MCP; existing
  diagram tests unchanged and passing.
- [ ] **Step 2:** Implement; `npx jest components/colophon` → PASS.
- [ ] **Step 3:** Commit `feat(colophon): the reply diagram boxes the MCP server`.

### Task 7: Tour and docs

**Files:**
- Modify: `content/tour-brief.md` (beat 7 Writing, beat 9 colophon), `content/site-tour.json` (the matching two `say`
  lines), `CLAUDE.md`

Tour: beat 7 gains one clause that the paper can also be plugged into your own agent over MCP; beat 9 gains that the
colophon shows how to plug my writing into your agent with my MCP server. Edit the brief and the two recorded `say`
lines to the same wording by hand (precedent: commit f420c54); leave `recordedAt`, `model`, `targets` as they are.
CLAUDE.md: a short "MCP server" subsection after "OpenAI Integration" (route, Streamable HTTP stateless, three tools,
the 10/min + 300/day search limit under the firewall's 20/min on `/api/`, never log topics, discovery points), and
the `/colophon` paragraph mentions the MCP section.

- [ ] **Step 1:** `npx jest lib/site-tour.test.ts content` → PASS (`tourProblems` stays empty; under 120 s).
- [ ] **Step 2:** Commit `docs(mcp): the tour and CLAUDE.md mention the MCP server`.

### Task 8: Finish

- [ ] **Step 1:** `npm run lint`, `npm test`, `npm run build` all green. Paste the summary lines in the PR.
- [ ] **Step 2:** Push `feat/mcp-server`; open a PR to `main` titled "MCP server: my writing, in your agent", body
  linking the spec and this plan, listing what changed and how to try it (the `claude mcp add` line against the
  preview URL + `/api/mcp`). Don't merge.
- [ ] **Step 3:** Message `brainstomer` with the PR link, test counts, anything you decided that the plan left open,
  and anything you skipped or couldn't verify (e.g. search on localhost without the Jev key).
