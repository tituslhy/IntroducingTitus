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
