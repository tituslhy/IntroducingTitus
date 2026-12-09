#!/usr/bin/env bash
# Runs after the checker (the checker never runs this). Turns its structured
# output into a comment: findings, an all-clear, or why the check didn't run.
# Posts it on the PR when PR is set, and always writes it to the run's Summary.
#
# Env: STRUCTURED (the action's structured_output JSON, may be empty),
#      EXEC (its execution file), SLUGS (comma-separated, what was checked),
#      PR (number or empty), MODEL (display name), RUN_URL, GITHUB_STEP_SUMMARY.
#
# Exits 1 when the check didn't run (usage limit or error), so the job shows
# as failed and "Re-run failed jobs" re-runs just this check. Exits 0 otherwise,
# findings or not: the checker advises, it never blocks the PR.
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

failed=false
{
  echo "### Checker (${MODEL:-Claude})"
  echo
  if [[ "$state" == "limit" ]]; then
    failed=true
    echo "Checker skipped: ${detail}"
    echo
    echo "The notes weren't checked. Read them against the article yourself, or re-run the check after the reset (open the run below → **Re-run failed jobs**). The PR can be merged either way."
  elif [[ "$valid" != true ]]; then
    failed=true
    echo "The checker didn't finish, so the notes weren't checked. Read them against the article yourself, or re-run the check (open the run below → **Re-run failed jobs**). The PR can be merged either way."
  else
    jq -r '
      .articles[]
      | "**\(.slug)**: checked \(.notes_checked // "?") notes, "
        + (if (.findings | length) == 0 then "everything matches the article."
           else "\(.findings | length) to look at:" end),
        "",
        (.findings[]
          | "- **\(.where)**: the note says \"\(.note_says)\".\n"
            + "  The article: \"\(.article_says)\".\n"
            + "  \(.problem)"),
        ""
    ' <<<"$STRUCTURED"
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
