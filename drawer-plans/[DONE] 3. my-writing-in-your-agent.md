# Plan 3: my writing, inside your agent (an MCP server)

**Owner:** Titus · **Status:** done (PRs #32, #33, #34, merged 2026-11-30) · **Date:** 2026-11-30
**Spec:** `docs/superpowers/specs/2026-11-30-mcp-writing-server-design.md` (amended the same day: private by key)
**Build plan:** `docs/superpowers/plans/2026-11-30-mcp-writing-server.md`

This one grew out of Ask Titus rather than living in the drawer. It's the same search over my articles, offered to
someone else's agent through MCP. Unlike plans 1 and 2, it was written up as a record after it shipped, not as a
plan before.

## How we got here

After plan 2, I asked for a fresh round of ideas for the site ("nothing is off limits"). Seven came back (listed in
the README under "Ideas for the next round"). I picked **the MCP server**: I write about MCP, A2A and ACP, and this
makes the site *run* one of the protocols I write about, which almost no personal site does.

It was built in a new way: Opus brainstormed and wrote the spec and plan in one Claude Code session, a separate Sonnet
session (`developer`) built it from the plan, and Opus reviewed the PR before I merged.

## What it is

An MCP server at **`/api/mcp`**, part of the same Next.js app and the same Vercel deploy. Anyone I give a key to can
plug my Medium articles into Claude, Cursor or their own agent, and search and read them from there.

| Tool | What it does |
|---|---|
| `search_writing` | Finds my articles on up to 3 topics, three at a time, with a `cursor` for the next three |
| `read_article` | Returns one article in full, or just one section of it |
| `browse_writing` | Lists every article, grouped by theme |

- **Articles only.** No chat, no answers, no OpenAI call. The caller's model does the thinking on their own tokens;
  the site pays only for Jev searches.
- **Same search as Ask Titus.** It reuses `searchMyWriting` and the take-turns-between-topics merge (moved into
  `lib/writing-merge.ts`). Following a cursor never calls Jev again, so "more" is free.
- **An outage never looks like "nothing written".** If Jev is down, the agent is told search is unavailable and to try
  `browse_writing`. Only a real empty result says no article covers it.

## The big decision: private, by API key

The first design was public, like the site, and advertised in three places (a masthead line on the Writing page, the
colophon, and `/llms.txt`). Before merging I asked whether "everyone in the universe" could reach it with their
agents. They could, and every search spends Jev credit (USD 5, shared with Ask Titus), so a script hammering it could
break Ask Titus's search. **Decision (2026-11-30): every call needs a key.** I want visitors to use my own front end,
Ask Titus.

- Keys live in the Vercel env var `MCP_API_KEYS` as `name=key` pairs (`openssl rand -hex 32` makes one). Callers send
  `Authorization: Bearer <key>`.
- **Fails closed:** no variable, or no valid key in it, refuses every call. The key is checked first, before anything
  else is read, and compared in constant time.
- A refusal says "This MCP server is private. Write to tituslhy@gmail.com for a key."
- **Where it's mentioned now:** only the colophon section "My writing, inside your agent" (`/colophon#mcp`: private,
  write to me for a key, no URL) and the MCP server box on the colophon's "Anatomy of a reply" diagram. The masthead
  line, the tour clause and the `/llms.txt` mention were removed. `/llms.txt` stays, as a plain map of my articles.

## Safety

- **Limits:** new searches are limited to 10 a minute and 300 a day per visitor in the app, plus a Vercel Firewall
  rule on `/api/` (20 requests a minute per IP). Request bodies over 16 KB are refused.
- **What's logged:** one line per tool call with the key's *name*, the tool, timing and counts. Never the search
  terms, cursors, article ids, IPs or keys. A refused call logs only that it was refused.

## Testing it

- **Unit tests:** 122 suites, 5,135 tests passing at merge; build and TypeScript clean.
- **Smoke tests in the shell** (PR #32): `scripts/mcp-smoke-local.sh` (against `npm run dev`, reads the key from
  `.env.local`) and `scripts/mcp-smoke-remote.sh` (against a Vercel URL, asks for the key and, for a protected
  preview, the bypass token, without echoing either). Each prints what to expect beside each check.
- **A real Python agent** (PRs #33, #34): `python/main.py`, a small FastMCP client that lists the tools, searches,
  pages with the cursor and reads an article. It takes `MCP_URL` and `MCP_KEY` from the environment, then
  `.env.local`, defaulting to localhost. Run it with `uv run --project python python/main.py`; details in
  `python/README.md`.

## Left open, on purpose

- **One topic failing quietly.** If a search covers two topics and Jev fails on only one, the other's results come
  back with no warning. Rare and harmless; fix it only if it bites.
- **An A2A agent card** and **a line in Ask Titus's prompt mentioning the server** were both kept out of scope.
