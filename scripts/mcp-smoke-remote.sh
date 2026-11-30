#!/usr/bin/env bash
# Smoke test of the private MCP server (app/api/mcp/route.ts) on a Vercel deployment.
#   bash scripts/mcp-smoke-remote.sh [base URL]
# e.g. bash scripts/mcp-smoke-remote.sh https://introducing-titus.vercel.app
# Asks for the MCP key (the hex only, not the name=) and, for a protected preview, the
# project's "Protection Bypass for Automation" token (Enter to skip on a public URL).
# Neither is echoed or stored. Check 7 spends one Jev search. Local counterpart:
# scripts/mcp-smoke-local.sh.
BASE="${1:-https://introducing-titus-git-feat-mcp-server-tituslhys-projects.vercel.app}"
URL="${BASE%/}/api/mcp"

read -rsp "MCP key (the hex you saved in Vercel, without the name): " KEY; echo
read -rsp "Vercel Protection Bypass token (Enter to skip if the URL is public): " BYPASS; echo

[ -z "$KEY" ] && { echo "No MCP key entered (paste the hex, then press Enter). Try again."; exit 1; }
BYP=(-H "x-vercel-protection-bypass: ${BYPASS:-none}")
[ -z "$BYPASS" ] && BYP=(-H "x-no-bypass: 1")
echo "Got a key of ${#KEY} characters and a bypass token of ${#BYPASS} characters."

post() { curl -s -X POST "$URL" "${BYP[@]}" -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' "$@"; }
code() { curl -s -o /dev/null -w '%{http_code}' "${BYP[@]}" "$@"; }

echo
echo "Target: $URL"
echo "0. Is the server reachable? (a 401 with JSON is good; a Vercel login page / 401 HTML is the protection wall)"
curl -s -i -X POST "$URL" "${BYP[@]}" -H 'content-type: application/json' -d '{}' | sed -n '1p;/^www-authenticate/Ip;$p' | cut -c1-120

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
echo "7. search_writing (costs one Jev search; want article titles):"
post -H "Authorization: Bearer $KEY" -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"search_writing","arguments":{"topics":["agent memory"]}}}' | grep -o '"title\\":\\"[^\\]*' | head -3
echo
echo "Done."
