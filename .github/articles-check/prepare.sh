#!/usr/bin/env bash
# Runs before the checker (the checker never runs this). For each article to
# check it writes two small files the checker reads, so it never has to open
# the large content files:
#   .articles-check/<slug>/article.md   the article's title and text
#   .articles-check/<slug>/notes.json   the drafted summary, keywords and section notes
#
# Which articles: SLUGS (comma-separated, from a hand-started run) or else
# every feed post this branch adds compared with origin/main.
# Prints slugs=<a,b> for $GITHUB_OUTPUT (empty when there is nothing to check).
set -euo pipefail

out=".articles-check"
rm -rf "$out"
mkdir -p "$out"

if [[ -n "${SLUGS:-}" ]]; then
  list="$(tr ',' '\n' <<<"$SLUGS")"
else
  list="$(git diff --name-only --diff-filter=A origin/main...HEAD -- content/feed-posts/ \
    | sed -n 's#^content/feed-posts/\(.*\)\.json$#\1#p')"
fi

checked=()
while IFS= read -r slug; do
  slug="$(tr -d '[:space:]' <<<"$slug")"
  [[ -z "$slug" ]] && continue
  if [[ ! "$slug" =~ ^[a-z0-9][a-z0-9-]{0,199}$ ]]; then
    echo "skipping a slug that isn't one: $slug" >&2
    continue
  fi
  if ! jq -e --arg s "$slug" 'any(.[]; .slug == $s)' content/articles.json >/dev/null \
    || ! jq -e --arg s "$slug" 'has($s)' content/article-notes.json >/dev/null; then
    echo "skipping $slug: not in content/articles.json and content/article-notes.json" >&2
    continue
  fi
  mkdir -p "$out/$slug"
  jq -r --arg s "$slug" '.[] | select(.slug == $s) | "# \(.title)\n\n\(.body)"' content/articles.json \
    > "$out/$slug/article.md"
  jq --arg s "$slug" '.[$s] | {summary, keywords, sections}' content/article-notes.json \
    > "$out/$slug/notes.json"
  checked+=("$slug")
done <<<"$list"

joined="$(IFS=,; echo "${checked[*]:-}")"
echo "slugs=$joined"
