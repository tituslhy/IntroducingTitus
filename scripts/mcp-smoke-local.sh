#!/usr/bin/env bash
# Smoke test of the private MCP server (app/api/mcp/route.ts) on localhost.
# Run from the repo root while `npm run dev` is running:
#   bash scripts/mcp-smoke-local.sh [port]      (default port 3000)
# Reads the first `name=key` pair of MCP_API_KEYS from .env.local; never prints the key.
# Check 7 spends one Jev search and needs TYPESAFE_API_KEY. Expected results are printed
# beside each check. Remote counterpart: scripts/mcp-smoke-remote.sh.
set -u
PORT="${1:-3000}"
URL="http://localhost:$PORT/api/mcp"

LINE=$(grep -E '^MCP_API_KEYS=' .env.local | tail -1)
[ -z "$LINE" ] && { echo "No MCP_API_KEYS line in .env.local"; exit 1; }
FIRST=$(echo "${LINE#MCP_API_KEYS=}" | tr -d '"' | cut -d, -f1)
NAME="${FIRST%%=*}"
KEY="${FIRST#*=}"
echo "Using key named: $NAME (${#KEY} characters)"
[ "$FIRST" = "$KEY" ] && { echo "The entry has no name: write it as MCP_API_KEYS=<name>=<key> (the server ignores a bare key)."; exit 1; }
[ "${#KEY}" -lt 32 ] && echo "WARNING: key is under 32 characters, the server will ignore it"

post() { curl -s -X POST "$URL" -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' "$@"; }
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }

echo
echo "1. No key (want 401):           $(code -X POST "$URL" -H 'content-type: application/json' -d '{}')"
echo "2. Wrong key (want 401):        $(code -X POST "$URL" -H 'content-type: application/json' -H 'Authorization: Bearer wrong' -d '{}')"
echo "3. GET, no key (want 401):      $(code "$URL")"
echo "4. GET, right key (want 405):   $(code "$URL" -H "Authorization: Bearer $KEY")"

echo
echo "5. tools/list with the key (want the three tool names):"
post -H "Authorization: Bearer $KEY" -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | grep -o '"name":"[a-z_]*"' | sort -u

echo
echo "6. browse_writing (want a themes list):"
post -H "Authorization: Bearer $KEY" -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"browse_writing","arguments":{}}}' | cut -c1-140

echo
echo "7. search_writing (costs one Jev search; want article titles, not 'unavailable'):"
post -H "Authorization: Bearer $KEY" -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"search_writing","arguments":{"topics":["agent memory"]}}}' | grep -o '"title\\":\\"[^\\]*' | head -3
echo
echo "Done. In the dev server's terminal you should see {\"event\":\"mcp_auth_refused\"} lines for 1-3, and mcp_tool lines with \"client\":\"$NAME\"."
