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

The URL and the key must belong together. A key from one place is a 401 on another. By default `main.py` calls the local dev server with the first key in `.env.local`, so with `npm run dev` running you need nothing else. To call another server, set two environment variables:

| Target | `MCP_URL` | `MCP_KEY` |
|---|---|---|
| Local (default) | not needed (`http://localhost:3000/api/mcp`) | not needed (first key in `MCP_API_KEYS` in `.env.local`) |
| Production | `https://introducing-titus.vercel.app/api/mcp` | the key saved in Vercel's `MCP_API_KEYS` (a Secret, so keep it somewhere safe) |

`MCP_API_KEYS` is a list of `name=key` pairs, for example `titus-local=<64 hex>`. The client sends only the key, never the `name=` part, so give `MCP_KEY` the bare hex.

```bash
export MCP_URL=https://introducing-titus.vercel.app/api/mcp
read -rs MCP_KEY && export MCP_KEY    # paste the hex, press Enter; nothing is echoed
uv run --project python python/main.py
```

Never put a key in this file or commit one.

## What you should see

- the three tool names: `search_writing`, `read_article`, `browse_writing`
- a few article ids and titles for "agent memory"
- the titles of the next page, fetched with the cursor
- the first 300 characters of the top article

Search needs Jev (`TYPESAFE_API_KEY`, in `.env.local` locally). Without it, `search_writing` raises "Search is unavailable right now; try browse_writing".

For a plain curl check with no Python, use `scripts/mcp-smoke-local.sh` or `scripts/mcp-smoke-remote.sh`. More on the server: the "MCP Server" section of `CLAUDE.md`.
