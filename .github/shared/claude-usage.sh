#!/usr/bin/env bash
# Reads the execution file a claude-code-action run leaves behind and says
# whether Titus's Claude subscription limit got in the way. Shared by the
# issue agent and the articles check (both run on CLAUDE_CODE_OAUTH_TOKEN,
# the same allowance as his own Claude Code sessions).
#
#   bash .github/shared/claude-usage.sh "$EXEC" >> "$GITHUB_OUTPUT"
#
# Prints two lines:
#   state=ok|warning|limit|unknown
#   detail=<one sentence for a comment, or empty>
#
# limit:   the run failed (or never answered) after a rate_limit_event was
#          "rejected", or it ended on an error that reads like a usage limit
#          (or HTTP 429).
# warning: Claude said the allowance is close ("allowed_warning"), or a limit
#          was hit mid-run (say, Opus) but the run still finished.
# unknown: no execution file to read.
# Never fails: a file it can't parse counts as unknown.
set -uo pipefail

exec_file="${1:-}"

emit() {
  # One line each, whatever the text held.
  local state="$1" detail="$2"
  printf 'state=%s\n' "$state"
  printf 'detail=%s\n' "$(printf '%s' "$detail" | tr '\n\r' '  ')"
}

if [[ -z "$exec_file" || ! -s "$exec_file" ]]; then
  emit unknown ""
  exit 0
fi

out="$(jq -r '
  def kind:
    { "five_hour": "5-hour session limit",
      "seven_day": "weekly limit",
      "seven_day_opus": "weekly Opus limit",
      "seven_day_sonnet": "weekly Sonnet limit",
      "overage": "usage credits limit" }[. // ""] // "usage limit";
  # Singapore time (UTC+8, no daylight saving), from seconds or milliseconds.
  def sgt:
    if type == "number" then
      (if . > 100000000000 then (. / 1000 | floor) else . end) + 28800
      | strftime("%a %d %b %H:%M") + " SGT"
    else null end;
  (if type == "array" then . else [.] end) as $m
  | ($m | map(select(.type? == "rate_limit_event") | .rate_limit_info // {})) as $events
  | ($events | map(select(.status == "rejected")) | last) as $hit
  | ($events | map(select(.status == "allowed_warning")) | last) as $near
  | ($m | map(select(.type? == "result")) | last // {}) as $r
  | (($r.result // "") | tostring) as $text
  | ($r == {} or $r.is_error == true) as $failed
  | if $hit != null and $failed then
      "limit\tClaude usage limit reached (\($hit.rate_limit_type | kind)\(
        ($hit.resets_at | sgt) as $t | if $t then ", resets \($t)" else "" end))."
    elif ($r.is_error == true)
         and (($r.api_error_status == 429)
              or ($text | test("hit your [a-z -]*limit|usage limit reached"; "i"))) then
      "limit\tClaude usage limit reached: \($text | .[0:200])"
    elif $hit != null then
      "warning\tClaude usage hit the \($hit.rate_limit_type | kind) during the run, which still finished\(
        ($hit.resets_at | sgt) as $t | if $t then "; it resets \($t)" else "" end)."
    elif $near != null then
      "warning\tClaude usage is close to the \($near.rate_limit_type | kind)\(
        if ($near.utilization | type) == "number"
        then " (\($near.utilization * 100 | round)% used)" else "" end)\(
        ($near.resets_at | sgt) as $t | if $t then ", resets \($t)" else "" end)."
    else
      "ok\t"
    end
' "$exec_file" 2>/dev/null)"

if [[ -z "$out" ]]; then
  emit unknown ""
  exit 0
fi

emit "${out%%$'\t'*}" "${out#*$'\t'}"
