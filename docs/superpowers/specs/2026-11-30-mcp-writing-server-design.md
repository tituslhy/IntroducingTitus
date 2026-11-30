> **2026-11-30: private by key; see CLAUDE.md.**

# MCP server: my writing, in your agent

Date: 2026-11-30. Status: approved in conversation by Titus 2026-11-30; this doc written from that conversation.

## Why

"AI engineer" is a title anyone can claim now. The site's job (for now: showcase, reputation, enjoyment; hiring later)
is to make people in GenAI trust my judgement because they can see the work. I write about MCP, A2A and ACP; this
makes the site *run* MCP. Anyone can plug my Medium articles into Claude, Cursor or their own agent and search and
read them there. Almost no personal site does this, it shows the working, and it was fun to design.

The articles are the most context-heavy part of the site, so they are the only thing served.

## Goals

- An MCP server at **`/api/mcp`** on the existing Next.js app (same repo, same Vercel deploy, same `npm run dev`).
  Transport: **Streamable HTTP, stateless** (no session held between calls; every tool call is one POST).
- Three **read-only tools over my Medium articles only**: `search_writing`, `read_article`, `browse_writing`.
- **Progressive disclosure, like Ask Titus:** Jev ranks everything that passes, the server hands over three at a time,
  and the caller's model asks for more if it needs it. The caller's model does the thinking (on their tokens); the
  site pays only for Jev searches.
- People can **find it**: a wire-service line in *The Titus Times* masthead, a colophon section with the URL and
  one-line setup, and an `/llms.txt`.
- The colophon's architecture diagram **boxes the MCP server and labels it explicitly as MCP**. The tour mentions it.

## Non-goals

- No chat, no answers, no OpenAI call. The server never runs GPT; nobody gets a free model through my key.
- Nothing but articles: no roles, projects, education, tools, profile, fit brief.
- No MCP resources or prompts, only tools. No auth (public, like the site). No A2A agent card (maybe later).
- No change to Ask Titus's prompt, tools or evals. (A prompt line so Ask Titus can mention the MCP server is a
  possible follow-up, not this work: it would need an eval rerun.)
- No automatic article refresh: the server serves whatever the last `npm run articles:build` produced. (Automating
  that is a separate idea.)

## Anti-goals (a failure even if it works)

- **Logging what strangers' agents search for.** Search terms can carry someone's private context. Log timing and
  counts only, never the topics, cursor contents or article text: the same rule as Ask Titus's
  `copilot_writing_search` log line (`lib/copilot-tools.ts`).
- **A different search from Ask Titus's.** Ranking must come from the same `searchMyWriting` (lib/writing-search.ts)
  and `mergeByTopic` (lib/copilot-tools.ts), so a fix in one is a fix in both.
- **Trusting the caller.** Every argument is validated; article ids must exist in the corpus; a cursor is data to
  check, never trusted.
- **Breaking the site.** Ask Titus, `/api/chat`, `/api/fit`, `/api/transcribe` and every page behave exactly as before.

## Constraints

- Next.js 16 App Router on Vercel (Fluid Compute, Node runtime; never `runtime = 'edge'`).
- `lib/articles.ts`, `lib/writing-search.ts` are **server-only** (they import every article body).
- Jev key: `TYPESAFE_API_KEY` (read by the TypeSafe SDK). With no key, `searchMyWriting` fails open with
  `fallback: "stage1_failed"` and returns `[]`.
- Libraries (settled 2026-11-30): **`mcp-handler` 2.x** (latest 2.4.0), which depends on
  **`@modelcontextprotocol/server` 2.x** (not `@modelcontextprotocol/sdk`, which stops at 1.x). That package brings
  its own nested `zod ^4.2` as a normal dependency; the app's `zod` 3.25.76 stays as it is. Do **not** upgrade the
  app's Zod. If the tool schemas don't type-check with the app's `zod/v4`, add a direct aliased dependency used only
  by the MCP code (e.g. `"zod4": "npm:zod@^4.2.0"`) and import from it there.
- Spend protection (settled 2026-11-30): Titus already has a **Vercel Firewall rate-limit rule on `/api`**, which
  covers `/api/mcp` across instances. Jev is **prepaid credit** (a few dollars), which is the real spending ceiling.
  Ask Titus and the MCP server **share that credit**: if MCP use drains it, Ask Titus's article search fails open too
  (until topped up). Accepted trade-off; no global counter, no new storage.
- Rate limits are in-memory per instance (`createRateLimiter` in `lib/api-guards.ts`), as for every other route.
- **No `checkOrigin`** on `/api/mcp`: MCP clients call from servers and desktops, not from this site's pages, so an
  origin check would reject every real client.
- Voice and copy rules from CLAUDE.md apply to every visible string: first person, plain, no emoji, no exclamation
  marks, no "thought leader"-style words.

## Approaches considered

1. **A route in the site, with Vercel's `mcp-handler`** (chosen). Same repo and deploy, reuses the TypeScript search
   code directly, no extra network hop, rate limits and logs like every other route.
2. **A separate Python server on Prefect Horizon** (formerly FastMCP Cloud, free for personal projects). Rejected:
   the search (Jev, corpus, notes) is TypeScript in this app, so Horizon would either duplicate it in Python or call
   the site over HTTP (an extra hop of latency, two deploys and two places to secure). No published rate limits.
3. **A separate repo/service on Vercel.** Rejected: all of 2's duplication with none of the benefit.

## Design

### The tools

Article **id** everywhere = the 12-character Medium post id (`mediumPostId(article.url)` in lib/citation-ledger.ts),
the same id the library tree and `/writing?read=` use. Fall back to the slug only if an article has no post id (as
`renderWritingTree` does).

**`search_writing`**: find my articles on up to 3 topics, best first, three at a time.
- Input: `topics: string[]` (1–3; validate exactly like `parseSearchWritingArgs`: trim, drop blanks, dedupe
  case-insensitively, cap each at 300 chars) **or** `cursor: string` (from a previous result; when present, topics
  are ignored).
- New search: one `searchMyWriting(topic)` per topic in parallel, merged with `mergeByTopic`. Return the first
  `PAGE_SIZE` (3) articles plus `cursor` for the rest (omitted when none remain) and `remaining` (count).
- Cursor: base64url of compact JSON `{ "v": 1, "t": [topics], "r": [[id, topicIndex, relevance, score], ...] }`:
  the topics once, then the remaining ranked articles (at most 30), each pointing at its topic by index, so pages
  after the first keep their ranking data and the cursor stays small (well under the 16 KB body cap even with three
  300-character topics). Round relevance and score to 3 decimals. Following a cursor **never calls Jev**. Decoding
  validates shape, version, lengths, index ranges and number ranges, and that each id is in the corpus; unknown ids are
  dropped; a malformed cursor is a tool error ("That cursor isn't valid; run a new search."). The cursor holds only
  public article ids, the caller's own topics and numbers, so it needs no signature. (The topics travel back to the
  caller only; they are still never logged.)
- Each article returned: `id`, `title`, `url` (Medium), `published` (YYYY-MM-DD), `coAuthors` (when set), `summary`,
  `keywords`, `outline` (headings), `sectionNotes` (when the build has drafted them), `topic` (the first topic that
  found it), `relevance`, `score`. **No body**: the caller reads with `read_article`. (No section picking either: Ask
  Titus's `pickSections` costs an extra Jev call per article; over MCP the outline and section notes let the caller's
  model choose.)
- Empty results: if any topic's trace has `fallback: "stage1_failed"`, return a tool error "Search is unavailable right
  now; try browse_writing." Otherwise `{ articles: [], note: "No article of mine covers this." }`. The two must never
  be confused (an outage must not read as "I haven't written about it").

**`read_article`**: the full text of one article.
- Input: `id: string` (Medium post id; also accept a full Medium URL or slug, resolved with `articleIdOf` /
  `articleByUrl`), optional `section: string`.
- Sections: `search_writing` and `read_article` both return **`sections: [{ key, heading }]`** (from `splitSections`
  in lib/article-sections.ts: the exact keys, including suffixes like "(intro)" and "(2)") alongside `outline`, and
  tool descriptions say to pass a `key` from that list. Matching a caller's `section` is forgiving: exact key first,
  then the same comparison after `normalizeHeading` (so non-breaking spaces, case and spacing don't matter).
- Output: `id`, `title`, `url`, `published`, `coAuthors`, `words`, `outline`, and `body` (the full Markdown) **or**,
  with `section`, just that section's text plus its heading. Unknown id or section → tool error naming what's valid
  ("No article with that id; use search_writing or browse_writing to find one.").
- Full text is fine: I'm on Medium's free tier, so there are no member-read earnings to protect.

**`browse_writing`**: my themes, each with its articles. No input.
- Output: for each theme in `content/article-themes.json` (in file order, skipping empty ones): `id`, `name`,
  `description`, and its articles newest first as `{ id, title, published, summary }`. Built from the same data as
  `renderWritingTree` (lib/writing-tree.ts), so it matches the library map Ask Titus uses. No Jev call.

Tool results: JSON in a single `text` content block (and `structuredContent` too if the SDK version makes that
simple). Tool descriptions are written for another agent: what the tool returns, when to use it, and that citations
should name the article title and link its Medium URL.

Server identity: name `titus-writing`; `instructions`: one short paragraph saying these are Titus Lim's technical
articles (Lead AI Engineer, Singapore), to search or browse first, then read, and to cite the article title and
Medium URL. No contact details beyond the site URL.

### Guards and logging

- **The binding limit is Titus's Vercel Firewall rule** (checked 2026-11-30): request path starts with `/api/`,
  fixed window, **20 requests per 60 seconds per IP**, shared by every API route (chat, fit, transcribe, mcp). Every
  MCP JSON-RPC message (initialize, tools/list, each tool call) is one request against it. Don't change the rule.
- **In-app limit (my call), only for what spends Jev credit:** new searches (`search_writing` with topics),
  **10 a minute and 300 a day** per IP via `getClientIp` + `createRateLimiter` (two limiters, like
  `/api/transcribe`). Cursor pages, `read_article` and `browse_writing` get no in-app limit (they cost nothing; the
  firewall covers them). Limited → an MCP tool error with the retry time in words ("Search limit reached; try again in
  40 seconds. Reading and browsing still work.").
- Tool descriptions nudge efficient use within ~20 requests a minute: `browse_writing` gives the whole map in one
  call; `read_article` returns a whole article (or one section) in one call.
- Local `npm run dev` skips the firewall (it's Vercel's), so Titus can test his own Python agents locally.
- **No CORS headers:** every client named here (Claude Code, Claude Desktop, Cursor, agents) calls from a server or
  desktop app, not a browser page.
- **Body size:** reject requests over 16 KB before parsing (HTTP 413).
- **Timeouts:** searches already stop at `SEARCH_BUDGET_MS` (4 s) per topic; set the route's `maxDuration` to 30.
- **Logging:** one JSON line per tool call: `{ event: "mcp_tool", tool, ms, results, remaining?, fallback?,
  limited? }`. Never topics, cursors, ids requested, article text or IPs beyond what the rate limiter keeps in memory.
- **Tracing:** none (no LangSmith on this route).

### Discovery

- **The Titus Times masthead** (`components/writing/WritingPaper.tsx`): in the right column of the nameplate
  (`<header>`), under the existing "Ask what to read first" pill, one mono line linking to the colophon section:
  **"On the wire: plug this paper into your agent →"** (link to `/colophon#mcp`). Same type scale as the column's
  text; amber link per the site's link style; wraps on phones, never truncates or scrolls sideways. Shown in every
  edition (also on a pick view).
- **Colophon section** (`app/colophon/page.tsx`): a new `Section` titled **"Plug my writing into your agent"**, placed
  after "Recruiter mode" and before "How it's tested", reachable at a **stable** anchor `id="mcp"` (the folio-based
  `colophon-NN` ids shift when sections are added). In first person, plainly:
  - It's an **MCP server** (say "MCP", say "Model Context Protocol" once), Streamable HTTP, at the full URL
    `https://introducing-titus.vercel.app/api/mcp`, with a copy button (reuse an existing copy pattern on the site if
    there is one).
  - What it offers: the three tools in one line each; my Medium articles only; read-only; no chat.
  - How it works in two sentences: Jev ranks every article, three at a time; your model asks for more and does the
    thinking, on your tokens.
  - Setup, as copyable one-liners: Claude Code `claude mcp add --transport http titus-writing <URL>`; Cursor / other
    clients: the JSON snippet `{"mcpServers":{"titus-writing":{"url":"<URL>"}}}`.
  - Limits and privacy in one line each: "About 20 requests a minute in all, and 10 new searches a minute"; "Search
    terms aren't logged, only timing and counts."
- Also on the colophon: "Stack" gains `mcp-handler` / MCP TypeScript SDK; "What it won't do" gains a line that the MCP
  server hands your agent my articles and never chats or answers.
- **`/llms.txt`** (`app/llms.txt/route.ts`, static): `# Titus Lim`, a one-line blockquote summary, a short paragraph
  pointing agents at the MCP server URL, then `## Articles` grouped by theme as Markdown links (title → Medium URL,
  newest first), and `## Site` links to the six pages and the colophon. Generated from the corpus and themes, never
  hand-written.

### The colophon diagram ("Anatomy of a reply", components/colophon/ReplyDiagram.tsx)

Box up the MCP server and label it **MCP**, in **both** SVGs (desktop row and mobile column):
- A box titled **"your agent"** (sub: "Claude, Cursor, …") and a box titled **"MCP server"** (sub: "/api/mcp · 3
  tools"), joined by an arrow, drawn **dashed** like the voice step to show it's a second way in, not part of a reply.
- From "MCP server", an arrow into the existing **Jev filter** box (search_writing uses the same search) and a short
  note for `read_article` / `browse_writing` (e.g. "read · browse: straight from the corpus").
- New `DiagramKey`s `'agent' | 'mcp'`. The Try it replay never lights them: with `state` set they render as idle
  (dimmed), and they are never `pickable`. `measured` never sets them.
- Update the diagram's `description` (aria-label) and its doc comment to mention the MCP way in. No overlaps with
  existing boxes or labels at the current viewBoxes; enlarge a viewBox if needed rather than crowd.

### The tour (content/tour-brief.md, content/site-tour.json)

- Beat 7 (Writing) gains one clause: the paper can also be plugged into your own agent over MCP.
- Beat 9 (colophon) gains: it also shows how to plug my writing into your agent with my MCP server.
- Update `content/site-tour.json`'s matching `say` lines by hand to the same wording (the precedent is commit
  f420c54, which edited the brief and the recorded lines together), keeping `tourProblems` empty (the whole tour stays
  under `TOUR_BUDGET_MS`). Leave `recordedAt` and `model` unchanged. Titus may re-record later with his key
  (`npm run tour:record`).

### Docs

- CLAUDE.md: a short "MCP server" subsection after the Copilot API/OpenAI section (route, transport, three tools,
  limits, the never-log-topics rule, discovery points), and the colophon line in "Satellite page" mentions the MCP
  section.

## Testing

- Unit tests (through the `unit-test-writer` agent, per CLAUDE.md): argument validation for each tool; the cursor
  (round-trip, tampered, oversized, unknown ids, wrong version); search paging with a stubbed `searchMyWriting`
  (including `stage1_failed` vs genuinely empty); `read_article` by id, URL, slug, section, unknown; `browse_writing`
  matches `renderWritingTree`'s grouping; rate-limit messages; the log line never contains topics; `/llms.txt`
  content; the masthead line and link; the colophon section (anchor `mcp`, URL, setup lines); the diagram renders the
  two new boxes with "MCP" in both SVGs and never lights them; tour JSON still passes `tourProblems`.
- A route test that drives `/api/mcp` with real MCP JSON-RPC requests (`initialize`, `tools/list`, `tools/call`).
- Local smoke test with the MCP Inspector CLI against `npm run dev` (`tools/list`, `browse_writing`,
  `read_article`). Search needs `TYPESAFE_API_KEY`; if the local environment can't read `.env.local`, search is
  verified on the Vercel preview instead.
- `npm run lint`, `npm test`, `npm run build` all green.

## Left to the builder

- The exact `mcp-handler` 2.x / `@modelcontextprotocol/server` 2.x versions, and whether the aliased Zod 4 is needed
  (see Constraints; never upgrade the app's own Zod).
- Where the shared pieces live (e.g. a `lib/mcp-writing.ts` for tool logic, keeping the route thin), and whether to
  extract any helper from `lib/copilot-tools.ts` (allowed only if Ask Titus's behaviour and tests are unchanged).
- Exact diagram coordinates; exact copy wording within the rules above.
