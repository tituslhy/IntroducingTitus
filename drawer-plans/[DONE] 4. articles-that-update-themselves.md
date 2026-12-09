# Plan 4: articles that update themselves

**Owner:** Titus · **Status:** done (PR #35, merged 2026-12-01; grown since in PRs #42, #47, #48 and #51) · **Date:** 2026-11-30
**Specs:** `docs/superpowers/specs/2026-11-30-articles-sync-design.md`, `docs/superpowers/specs/2026-12-05-articles-sync-on-time-design.md`
**Build plans:** `docs/superpowers/plans/2026-11-30-articles-sync.md`, `docs/superpowers/plans/2026-12-05-articles-sync-on-time.md`

Like plan 3, this was written up as a record after it shipped (on 2026-12-10), not as a plan before. The specs above
hold the full design.

## How we got here

It was the first idea on the 2026-11-30 list. Before it, a new Medium post reached the site only after I asked Medium
for an export zip, waited for it, put it in `resources/` and ran `npm run articles:build`. Until then Ask Titus, the
Writing page, the article count and the MCP server all missed it. I wanted the site to notice a new post by itself and
hand me a PR to merge.

A Sonnet session built it from the plan, and Opus reviewed it before I merged.

## What it does

Every morning, `.github/workflows/articles-sync.yml` reads my Medium feed. When a post is new, it drafts what the
build would have written (the summary, keywords, section notes and desk) with `gpt-6-luna` and the same prompts as
`npm run articles:build`. Then it opens a "New article: …" PR. **Merging that PR is my review**: nothing reaches `main`
without it. Once merged, the post shows up everywhere: Ask Titus, Writing, the article count, `/llms.txt` and the MCP
server.

- **Matched by Medium post id**, never by URL, so a post my editor renames isn't added twice.
- **Feed posts are kept in the repo** (`content/feed-posts/<slug>.json`), so a full rebuild from an older zip never
  drops one. A rebuild that would drop an article stops and names it.
- **One PR at a time** from the `articles/sync` branch. While one is open, a run does nothing.
- **Member-only or cut-short posts** aren't added; the PR or issue says to use the zip for them.

## How it grew after the first PR

| When | What changed | PR |
|---|---|---|
| 2026-12-01 | LangSmith traces (one per article, in `personal-website`); failure issues close themselves; cron moved off the hour | #35 |
| 2026-12-05 | **On time.** GitHub's schedule ran 1 to 21 hours late, so a Vercel schedule (`vercel.json`, `app/api/articles-sync`, private) now starts the workflow at 08:17 Singapore through GitHub's API. GitHub's own cron stays as the backup | #42 |
| 2026-12-08 | Richer article notes; each run is titled by what started it | #47, #48 |
| 2026-12-09 | **The checker.** Claude Sonnet 5.5 fact-checks the drafted notes against the article (`articles-check.yml`), corrects the wrong ones on the PR's branch and comments with what it changed | #51 |

## When something goes wrong

- **Tests or the build fail:** the PR opens as a draft.
- **Any other error:** it opens an `articles-sync` issue, and the next good run closes it.
- **The OpenAI budget runs out:** it opens one `articles-budget` issue and the run stays green.
- **I close a PR without merging it:** the post is drafted again the next day.
- **The checker is out of Claude allowance:** it comments "Checker skipped" and its job fails, so "Re-run failed
  jobs" checks it later. It never blocks the PR.

## Cost and keys

- **OpenAI:** its own key (`OPENAI_API_KEY` in GitHub), in a project capped at USD 2. One article costs about
  USD 0.001. The site's own key is never in GitHub.
- **Claude:** the checker runs on my Claude subscription, like the issue agent.
- **GitHub:** the Vercel schedule uses `GITHUB_DISPATCH_TOKEN`, a token for this repository only that can do nothing
  but start workflows (Vercel, Production only).

## Practice run

Actions → "Articles sync" → Run workflow, with `pretend_new` set to an existing slug. This opens a "[Practice]" PR
from its own branch, which I close. The first one was green on 2026-12-01.

## Still open

The library tree that Ask Titus reads has a cap, `TREE_MAX_CHARS`, which fills in about a year. Once it's full the
sync opens an issue instead of a PR. See "Also open, outside these plans" in the README.
