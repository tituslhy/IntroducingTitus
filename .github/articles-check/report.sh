#!/usr/bin/env bash
# Runs after the checker (the checker never runs this). Turns its structured
# output into a comment: findings, an all-clear, or why the check didn't run.
# Posts it on the PR when PR is set, and always writes it to the run's Summary.
#
# Env: STRUCTURED (the action's structured_output JSON, may be empty),
#      EXEC (its execution file), SLUGS (comma-separated, what was checked),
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
    jq -r '
      def clean: tostring | gsub("[\r\n]+"; " ") | gsub("@"; "@\u200b");
      .articles[]
      | (.findings // []) as $f
      | "**\(.slug | clean)**: checked \(.notes_checked // "?") \(if .notes_checked == 1 then "note" else "notes" end), "
        + (if ($f | length) == 0 then "everything matches the article."
           else "\($f | length) to look at:" end),
        "",
        ($f[]
          | "- **\(.where | clean)**: the note says \"\(.note_says | clean)\".\n"
            + "  The article: \"\(.article_says | clean)\".\n"
            + "  \(.problem | clean)"),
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
