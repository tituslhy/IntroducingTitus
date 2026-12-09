#!/usr/bin/env bash
# Runs after the checker (the checker never runs this). Turns its structured
# output into a comment: the notes it fixed, findings left to look at, an all-clear, or why the check didn't run.
# Posts it on the PR when PR is set, and always writes it to the run's Summary.
#
# Env: STRUCTURED (the action's structured_output JSON, may be empty),
#      EXEC (its execution file), SLUGS (comma-separated, what was checked),
#      APPLIED (apply.mjs's per-finding results, may be missing), PUSH_RESULT (pushed, tests_failed,
#      push_failed, not_on_main, or empty when nothing was applied),
#      PR (number or empty), MODEL (display name), RUN_URL, GITHUB_STEP_SUMMARY.
#
# A valid answer is reported even if the run also logged a rate-limit event.
# Exits 1 when the check didn't run (usage limit or error) or left an article
# unchecked, so the job shows as failed and "Re-run failed jobs" re-runs just
# this check. Exits 0 otherwise, findings or not: the checker advises, it never
# blocks the PR.
set -euo pipefail

body="${RUNNER_TEMP:-/tmp}/articles-check-comment.md"
here="$(dirname "$0")"

usage="$(bash "$here/../shared/claude-usage.sh" "${EXEC:-}")"
state="$(sed -n 's/^state=//p' <<<"$usage")"
detail="$(sed -n 's/^detail=//p' <<<"$usage")"

if [[ -n "${PR:-}" && ! "$PR" =~ ^[0-9]+$ ]]; then
  echo "PR must be a number" >&2
  exit 2
fi

valid=false
if [[ -n "${STRUCTURED:-}" ]] && jq -e '.articles | type == "array"' <<<"$STRUCTURED" >/dev/null 2>&1; then
  valid=true
fi

# Slugs asked for that the answer doesn't cover (an empty answer covers none).
missing=""
if [[ "$valid" == true ]]; then
  missing="$(jq -r --arg slugs "${SLUGS:-}" '
    ([.articles[]?.slug] ) as $got
    | $slugs | split(",") | map(select(length > 0) | select(. as $s | $got | index($s) | not)) | join(", ")
  ' <<<"$STRUCTURED")"
fi

failed=false
{
  echo "### Checker (${MODEL:-Claude})"
  echo
  if [[ "$valid" == true ]]; then
    # Model text goes into a GitHub comment: one line per field, and no live @mentions.
    # A finding counts as fixed only once its correction is pushed; otherwise it stays a suggestion, with the reason.
    applied_json="$(cat "${APPLIED:-/nonexistent}" 2>/dev/null || true)"
    jq -e 'type == "object"' <<<"$applied_json" >/dev/null 2>&1 || applied_json='{}'
    jq -r --argjson applied "$applied_json" --arg push "${PUSH_RESULT:-}" '
      def clean: tostring | gsub("[\r\n]+"; " ") | gsub("@"; "@\u200b");
      def held:
        if $push == "tests_failed" then "the article tests failed with it, so nothing was pushed"
        elif $push == "push_failed" then "the push to this branch failed"
        elif $push == "not_on_main" then "the checker never pushes to main"
        else "it could not be applied" end;
      def plural($n; $word): "\($n) \($word)\(if $n == 1 then "" else "s" end)";
      .articles[]
      | .slug as $slug
      | [ (.findings // []) | to_entries[]
          | .value + { result: ($applied[$slug][.key] // {status: "suggested", reason: "it could not be applied"}) }
          | if .result.status == "fixed" and $push != "pushed"
            then .result = {status: "suggested", reason: held} else . end ] as $f
      | ([$f[] | select(.result.status == "fixed")]) as $fixed
      | ([$f[] | select(.result.status != "fixed")]) as $open
      | "**\($slug | clean)**: checked \(.notes_checked // "?") \(if .notes_checked == 1 then "note" else "notes" end), "
        + (if ($f | length) == 0 then "everything matches the article."
           elif ($open | length) == 0 then "fixed \(plural($fixed | length; "note")) (pushed to this branch; merging approves them):"
           elif ($fixed | length) == 0 then "\($open | length) to look at:"
           else "fixed \(plural($fixed | length; "note")) (pushed to this branch), \($open | length) to look at:" end),
        "",
        ($fixed[]
          | "- **\(.where | clean)**: fixed.\n"
            + "  Was: \"\(.result.before | clean)\"\n"
            + "  Now: \"\(.result.after | clean)\"\n"
            + "  Why: \(.problem | clean) The article: \"\(.article_says | clean)\"."),
        ($open[]
          | "- **\(.where | clean)**: the note says \"\(.note_says | clean)\".\n"
            + "  The article: \"\(.article_says | clean)\".\n"
            + "  \(.problem | clean)"
            + (if (.fix // "") != "" then "\n  Suggested: \"\(.fix | clean)\" (not applied: \(.result.reason | clean))." else "" end)),
        ""
    ' <<<"$STRUCTURED"
    if [[ -n "$missing" ]]; then
      failed=true
      echo "Not checked: ${missing}. Read those notes against the article yourself, or re-run the check (open the run below → **Re-run failed jobs**)."
    fi
  elif [[ "$state" == "limit" ]]; then
    failed=true
    echo "Checker skipped: ${detail}"
    echo
    echo "The notes weren't checked. Read them against the article yourself, or re-run the check after the reset (open the run below → **Re-run failed jobs**). The PR can be merged either way."
  else
    failed=true
    echo "The checker didn't finish, so the notes weren't checked. Read them against the article yourself, or re-run the check (open the run below → **Re-run failed jobs**). The PR can be merged either way."
  fi
  if [[ "$state" == "warning" ]]; then
    echo
    echo "_${detail}_"
  fi
  echo
  echo "Run: ${RUN_URL:-}"
} > "$body"

cat "$body"
if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
  cat "$body" >> "$GITHUB_STEP_SUMMARY"
fi
if [[ -n "${PR:-}" ]]; then
  gh pr comment "$PR" --body-file "$body"
fi

if [[ "$failed" == true ]]; then
  exit 1
fi
