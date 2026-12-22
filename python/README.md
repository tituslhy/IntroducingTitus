# Python clients for my site

Two folders, one script each, run from the **repo root** (they read `.env.local` from the folder you run them in) while the site is running:

| Folder | Talks to | Run |
|---|---|---|
| `mcp/` | the MCP server, `/api/mcp` | `uv run --project python python/mcp/main.py` |
| `a2a/` | the A2A agent, `/api/a2a` | `uv run --project python python/a2a/main.py` |

`uv` creates the `.venv` and installs the dependencies (`pyproject.toml`) the first time. It needs Python 3.14 (see `.python-version`). Both default to your local dev server (`npm run dev`); the key comes from `.env.local`.

# Calling my MCP server from Python

`mcp/main.py` is a small [FastMCP](https://gofastmcp.com) client for the site's MCP server (`/api/mcp`): it lists the tools, searches my writing, pages to the next three articles with the cursor, and reads one article.

The server is private. Every call needs an API key, sent as `Authorization: Bearer <key>` (FastMCP adds the `Bearer ` itself).

## Run it

From the **repo root** (the script reads `.env.local` from the folder you run it in):

```bash
uv run --project python python/mcp/main.py
```

`uv` creates the `.venv` and installs `fastmcp` and `python-dotenv` the first time. It needs Python 3.14 (see `.python-version`).

## Pick a server and its key

The URL and the key must belong together. A key from one place is a 401 on another. `mcp/main.py` takes each setting from the first of these that exists:

| Setting | 1. environment variable | 2. `.env.local` | 3. default |
|---|---|---|---|
| URL | `MCP_URL` | `MCP_URL=...` | `http://localhost:3000/api/mcp` |
| key | `MCP_KEY` (the bare hex) | the first key in `MCP_API_KEYS` | none (it stops with an error) |

So with `npm run dev` running and a key in `.env.local`, you need nothing else. For production:

| Target | URL | Key |
|---|---|---|
| Local | the default | the first key in `MCP_API_KEYS` in `.env.local` |
| Production | `https://introducing-titus.vercel.app/api/mcp` | the key saved in Vercel's `MCP_API_KEYS` (a Secret, so keep it somewhere safe) |

`MCP_API_KEYS` is a list of `name=key` pairs, for example `titus-local=<64 hex>`. The client sends only the key, never the `name=` part, so give `MCP_KEY` the bare hex.

To point at production without editing any file, use the environment:

```bash
export MCP_URL=https://introducing-titus.vercel.app/api/mcp
read -rs MCP_KEY && export MCP_KEY    # paste the hex, press Enter; nothing is echoed
uv run --project python python/mcp/main.py
```

Or put `MCP_URL=https://introducing-titus.vercel.app/api/mcp` in `.env.local` to make it the default. A `.env.local` URL with the local key is a 401 on production, so set `MCP_KEY` too, or switch the URL back to localhost. Next.js ignores an `MCP_URL` line, so it's safe to keep there. `.env.local` is gitignored.

Never put a key in this file or commit one.

## What you should see

- the three tool names: `search_writing`, `read_article`, `browse_writing`
- a few article ids and titles for "agent memory"
- the titles of the next page, fetched with the cursor
- the first 300 characters of the top article

Search needs Jev (`TYPESAFE_API_KEY`, in `.env.local` locally). Without it, `search_writing` raises "Search is unavailable right now; try browse_writing".

For a plain curl check with no Python, use `scripts/mcp-smoke-local.sh` or `scripts/mcp-smoke-remote.sh`. More on the server: the "MCP Server" section of `CLAUDE.md`.

# Calling my A2A agent from Python

`a2a/main.py` calls the site's A2A agent (`/api/a2a`) with the official [`a2a-sdk`](https://github.com/a2aproject/a2a-python) (pinned to 1.4.1) and checks every answer as it goes: each check prints `PASS` or `FAIL` with what came back, and the script exits 1 if any failed. It doubles as the example of how to call the agent.

The agent is private. Every call needs a key, sent as `Authorization: Bearer <key>`. The agent card is public.

## Before the first run

In `.env.local` (then restart `npm run dev`):

```bash
A2A_API_KEYS=titus-local=<64 hex>     # make the key with: openssl rand -hex 32
A2A_OPENAI_API_KEY=sk-...             # its own OpenAI project, capped at USD 2 a month (turn on "Enforce a hard limit" under Limits)
TYPESAFE_API_KEY=...                  # already there for Ask Titus: the search of my writing
```

Without `A2A_OPENAI_API_KEY` the agent answers 503 and the script stops after check 4 and says so.

## Run it

```bash
uv run --project python python/a2a/main.py
```

## The checks

| # | What it does | Wants |
|---|---|---|
| 1 | reads the agent card, with no key | name "Ask Titus", skills `ask` and `fit_brief`, the endpoint on the same site |
| 2 | calls with no key | 401 |
| 3 | calls with a wrong key | 401 |
| 4 | calls with the key but no `A2A-Version` header (an old 0.3 client) | JSON-RPC error `-32009` |
| 5 | `ask`, streamed: "What did you build at Illumina?" | a `·` line per step as it searches my writing, the answer printed as it arrives, then `completed` |
| 6 | looks that task up by id (`GetTask`) | `completed`, the same answer |
| 7 | `fit_brief`, not streamed, with `a2a/sample-jd.txt` as a data part | a verdict and one line per requirement (`strong`, `partial` or `not_on_file`), linking to pages of the site |
| 8 | looks the fit task up | no message history: the job description isn't kept |

One run makes two model calls and a few searches. Limits per key: `ask` 10 a minute and 20 a day; `fit_brief` 5 every 10 minutes and 30 a day (per server instance, so they reset when `npm run dev` restarts). Past a limit, checks 5 or 7 fail with a JSON-RPC error `-32029`, `rate_limited`, that says how many seconds to wait.

A job description always goes as a data part, never as plain text: text goes to `ask`, which is traced, and `fit_brief` never is.

## Pick a site and its key

Each setting comes from the first of these that exists:

| Setting | 1. environment variable | 2. `.env.local` | 3. default |
|---|---|---|---|
| URL | `A2A_URL` | `A2A_URL=...` | `http://localhost:3000` |
| key | `A2A_KEY` (the bare hex) | `A2A_KEY=...`, else the first key in `A2A_API_KEYS` | none (it stops and says so) |

`A2A_URL` is the site, not the endpoint: the script reads the agent card at `<A2A_URL>/.well-known/agent-card.json` and calls the endpoint the card names, which is built from the address the card was fetched from. `A2A_API_KEYS` is a list of `name=key` pairs, like `MCP_API_KEYS`; the script sends only the key.

To run it against production without editing any file:

```bash
export A2A_URL=https://introducing-titus.vercel.app
read -rs A2A_KEY && export A2A_KEY    # paste the production key, press Enter; nothing is echoed
uv run --project python python/a2a/main.py
```

A local key is a 401 on production: the script stops after check 4 and says the key and site don't belong together.

Never put a key in this file or commit one.

For a plain curl check with no Python, use `scripts/a2a-smoke-local.sh` or `scripts/a2a-smoke-remote.sh`. More on the agent: the "A2A Agent" section of `CLAUDE.md`.
