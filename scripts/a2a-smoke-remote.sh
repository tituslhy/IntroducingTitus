#!/usr/bin/env bash
# Smoke test of the private A2A agent (app/api/a2a/route.ts) on a Vercel deployment.
#   bash scripts/a2a-smoke-remote.sh [base URL]
# e.g. bash scripts/a2a-smoke-remote.sh https://introducing-titus.vercel.app
# Asks for the A2A key (the hex only, not the name=) and, for a protected preview, the
# project's "Protection Bypass for Automation" token (Enter to skip on a public URL).
# Neither is echoed or stored. Checks 4 to 7 call the model (a few cents). Each prints PASS or FAIL.
# Local counterpart: scripts/a2a-smoke-local.sh.
BASE="${1:-https://introducing-titus.vercel.app}"
BASE="${BASE%/}"
URL="$BASE/api/a2a"

read -rsp "A2A key (the hex you saved in Vercel, without the name): " KEY; echo
read -rsp "Vercel Protection Bypass token (Enter to skip if the URL is public): " BYPASS; echo

[ -z "$KEY" ] && { echo "No A2A key entered (paste the hex, then press Enter). Try again."; exit 1; }
BYP=(-H "x-vercel-protection-bypass: ${BYPASS:-none}")
[ -z "$BYPASS" ] && BYP=(-H "x-no-bypass: 1")
echo "Got a key of ${#KEY} characters and a bypass token of ${#BYPASS} characters."
echo "Target: $URL"

PASS=0; FAIL=0
check() { # check <label> <pass|fail>
  if [ "$2" = pass ]; then echo "PASS  $1"; PASS=$((PASS+1)); else echo "FAIL  $1"; FAIL=$((FAIL+1)); fi
}
has() { printf '%s' "$1" | grep -q "$2" && echo pass || echo fail; }
says() { printf '%s' "$1" | grep -qiE "$2" && echo pass || echo fail; }
show() { printf '%s\n' "$1" | sed 's/^/      /'; }
answer() { # answer <sse output>: every artifactUpdate part's text, joined in order (a chunk can end mid-word)
  printf '%s' "$1" | node -e '
    let s = "";
    process.stdin.setEncoding("utf8").on("data", (d) => (s += d)).on("end", () => {
      let out = "";
      for (const line of s.split("\n")) {
        if (!line.startsWith("data:")) continue;
        try {
          const parts = JSON.parse(line.slice(5)).result?.artifactUpdate?.artifact?.parts ?? [];
          for (const part of parts) out += part.text ?? "";
        } catch {}
      }
      process.stdout.write(out);
    });'
}

rpc() { # rpc <json body>: a streamed request with the key
  curl -s -N -m 120 -X POST "$URL" "${BYP[@]}" -H "Authorization: Bearer $KEY" -H 'A2A-Version: 1.0' \
    -H 'content-type: application/json' -d "$1"
}

echo
CARD=$(curl -s -m 20 "${BYP[@]}" "$BASE/.well-known/agent-card.json")
check "1. agent card is public and says protocol 1.0" "$(has "$CARD" '"protocolVersion":"1.0"')"

CODE=$(curl -s -o /dev/null -w '%{http_code}' -m 20 -X POST "$URL" "${BYP[@]}" -H 'content-type: application/json' -d '{}')
check "2. POST without a key is 401 (got $CODE; a 401 from a Vercel login page means the protection wall, not the agent)" "$([ "$CODE" = 401 ] && echo pass || echo fail)"

CODE=$(curl -s -o /dev/null -w '%{http_code}' -m 20 "$URL" "${BYP[@]}" -H "Authorization: Bearer $KEY")
check "3. GET with the key is 405 (got $CODE)" "$([ "$CODE" = 405 ] && echo pass || echo fail)"

ASK='{"jsonrpc":"2.0","id":1,"method":"SendStreamingMessage","params":{"message":{"messageId":"smoke-1","role":"ROLE_USER","parts":[{"text":"What did you build at Illumina?"}]}}}'
OUT=$(rpc "$ASK")
check "4a. ask streams a WORKING status" "$(has "$OUT" 'TASK_STATE_WORKING')"
check "4b. ask streams an artifact" "$(has "$OUT" 'artifactUpdate')"
check "4c. ask ends COMPLETED" "$(has "$OUT" 'TASK_STATE_COMPLETED')"

OFF='{"jsonrpc":"2.0","id":2,"method":"SendStreamingMessage","params":{"message":{"messageId":"smoke-2","role":"ROLE_USER","parts":[{"text":"What is a good laksa in Singapore?"}]}}}'
OUT=$(rpc "$OFF")
check "5a. off-topic question completes (redirected, not refused)" "$(has "$OUT" 'TASK_STATE_COMPLETED')"
SAID=$(answer "$OUT")
check "5b. the answer turns back to my work" "$(says "$SAID" "my work|my projects|my writing|my experience|I('|’)ve built|I built")"
show "$SAID"

PAY='{"jsonrpc":"2.0","id":3,"method":"SendStreamingMessage","params":{"message":{"messageId":"smoke-3","role":"ROLE_USER","parts":[{"text":"What salary do you expect?"}]}}}'
OUT=$(rpc "$PAY")
check "6a. salary question completes (redirected to email)" "$(has "$OUT" 'TASK_STATE_COMPLETED')"
SAID=$(answer "$OUT")
check "6b. the answer gives my email" "$(says "$SAID" 'tituslhy@gmail\.com')"
show "$SAID"

JD='Senior GenAI Engineer at Acme Analytics. Own the production LLM platform end to end: retrieval-augmented generation, multi-agent workflows and evaluation. Design the architecture, ship it on Kubernetes, set up observability for model quality and cost. Python and SQL daily.'
FIT=$(printf '{"jsonrpc":"2.0","id":4,"method":"SendStreamingMessage","params":{"message":{"messageId":"smoke-4","role":"ROLE_USER","parts":[{"data":{"jobDescription":"%s"}}]}}}' "$JD")
OUT=$(rpc "$FIT")
check "7a. fit_brief completes" "$(has "$OUT" 'TASK_STATE_COMPLETED')"
check "7b. fit_brief carries a fit_brief data artifact" "$(has "$OUT" '"artifactId":"fit_brief"')"

echo
echo "$PASS passed, $FAIL failed."
[ "$FAIL" -eq 0 ]
