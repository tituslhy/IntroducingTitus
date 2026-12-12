# Calling my MCP server from Python

`main.py` is a small [FastMCP](https://gofastmcp.com) client for the site's MCP server (`/api/mcp`): it lists the tools, searches my writing, pages to the next three articles with the cursor, and reads one article.

The server is private. Every call needs an API key, sent as `Authorization: Bearer <key>` (FastMCP adds the `Bearer ` itself).

## Run it

From the **repo root** (the script reads `.env.local` from the folder you run it in):

```bash
uv run --project python python/main.py
```

`uv` creates the `.venv` and installs `fastmcp` and `python-dotenv` the first time. It needs Python 3.14 (see `.python-version`).

## Pick a server and its key

The URL and the key must belong together. A key from one place is a 401 on another. `main.py` takes each setting from the first of these that exists:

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
uv run --project python python/main.py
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

`a2a_client.py` is a small client for the site's A2A agent (`/api/a2a`), built on the official [`a2a-sdk`](https://github.com/a2aproject/a2a-python) (pinned to 1.4.1). It reads the agent card, asks "What did you build at Illumina?" and prints the answer as it streams in, then sends `sample-jd.txt` as a job description and prints the fit brief.

The agent is private. Every call needs a key, sent as `Authorization: Bearer <key>`. The agent card is public.

## Run it

From the **repo root** (the script reads `.env.local` from the folder you run it in):

```bash
uv run --project python python/a2a_client.py
```

## Pick a site and its key

Each setting comes from the first of these that exists:

| Setting | 1. environment variable | 2. `.env.local` | 3. default |
|---|---|---|---|
| URL | `A2A_URL` | `A2A_URL=...` | `https://introducing-titus.vercel.app` |
| key | `A2A_KEY` (the bare hex) | `A2A_KEY=...`, else the first key in `A2A_API_KEYS` | none (it stops with an error) |

`A2A_URL` is the site, not the endpoint: the client reads the agent card at `<A2A_URL>/.well-known/agent-card.json` and calls the URL the card gives. The card names the endpoint after the address it was fetched from, so `A2A_URL=http://localhost:3000` talks to your dev server.

`A2A_API_KEYS` is a list of `name=key` pairs, like `MCP_API_KEYS`. The client sends only the key, never the `name=` part. To point at production without editing any file:

```bash
read -rs A2A_KEY && export A2A_KEY    # paste the hex, press Enter; nothing is echoed
uv run --project python python/a2a_client.py
```

Never put a key in this file or commit one.

## What you should see

- `Ask Titus - ['ask', 'fit_brief']`
- a few `·` lines as the agent searches my writing, then the answer, printed as it arrives
- the role and company from the sample job description, a one-line verdict, and one line per requirement (`strong`, `partial` or `not_on_file`) with links to the pages that back it

Limits per key: `ask` 10 a minute and 20 a day; `fit_brief` 5 every 10 minutes and 30 a day. Past a limit the server answers with a JSON-RPC error (`-32029`, `rate_limited`) that says how many seconds to wait.

For a plain curl check with no Python, use `scripts/a2a-smoke-local.sh` or `scripts/a2a-smoke-remote.sh`.
