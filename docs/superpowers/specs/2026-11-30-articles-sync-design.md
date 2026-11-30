# Articles that update themselves

Date: 2026-11-30. Status: approved in conversation by Titus 2026-11-30; this doc is written from that conversation.

## Why

Today a new Medium post reaches the site only after I ask Medium for an export zip and wait for it, put it in
`resources/`, and run `npm run articles:build`. Until then, Ask Titus, the Writing page (*The Titus Times*), the
article count and the MCP server all miss it. I want the site to notice a new post by itself and hand me a PR to
merge.

## What I see

Once a day, a GitHub Action reads my Medium feed. When there's a post the site doesn't have, it opens a PR titled
"New article: <title>". The description shows what was drafted: the summary, keywords, desk (theme), word count and
section notes. If it looks right, I merge it from my phone, Vercel deploys, and the post is everywhere. If something
breaks, the job opens a GitHub issue rather than failing silently.

## Facts the design rests on (checked 2026-11-30)

- `https://medium.com/feed/@tituslhy` returns the 10 latest posts, each with its full HTML (`content:encoded`; I'm
  not on Medium's paywall). All 10 are already in the corpus of 65.
- **Feed links point at the publication** (`medium.com/mitb-for-all/<slug>?source=rss…`), but the corpus stores
  `medium.com/@tituslhy/<slug>`. Each item's `guid` is `https://medium.com/p/<post id>`, and the post id is the hex at
  the end of every slug.
- **The feed HTML is shaped differently from the export:**
  - It opens with the subtitle as an `<h4>`.
  - It never repeats the title.
  - It ends with a tracking `<img>` and an `<hr><p>… was originally published in …</p>` footer.
- `resources/` (the export) is gitignored, so GitHub's runners never have it.
- `link-check.yml` notes that Medium refuses link checkers. Whether it also refuses GitHub's runners on the feed is
  unknown and must be tested first.
- `scripts/build-articles.ts` refuses to write the corpus while any note or theme assignment has `reviewed:false`.

## Decisions

1. **Source: the RSS feed.** It is read daily (08:17 Singapore, off the hour because GitHub can delay or drop runs at the top of it), plus on demand. The zip remains the full refresh;
   the feed only adds posts that are new.
2. **Match by post id**, never by URL. The corpus URL is `https://medium.com/@tituslhy/<slug>` (no query string), the
   same form the export gives. No `publication` is set from the feed link.
3. **Merging is the review.**
   - The job drafts the note (summary, keywords), section notes and desk with the same prompts and model the build
     uses today.
   - It writes `reviewed: true` on the new article's note and on its theme assignment.
   - The PR description puts all of it in front of me. To change anything, I edit the files on the PR branch before
     merging.
   - The rest of the review gate is unchanged.
4. **Feed posts are kept in the repo**, as `content/feed-posts/<slug>.json`, each with its id, url, title,
   publishedAt and html. `npm run articles:build` reads them as a third source, beside the export and the joint
   articles. On a clash (the same Medium post id, even under a renamed slug) the export wins. A full rebuild from an older zip therefore never drops a post the feed
   added.
5. **A full rebuild never drops an article silently.** If a slug in the current `content/articles.json` is missing
   from every source, the build stops and names it, unless `--allow-drop` is passed.
6. **The key.** I add a separate OpenAI project key with a small monthly budget cap (about USD 2) as the GitHub secret
   `OPENAI_API_KEY`, set on the sync step only. The site's own key is never in GitHub.
   (Renamed from `OPENAI_API_KEY_ARTICLES` on 2026-12-01 at Titus's request; it is still a separate project key with the cap.)
7. **One PR at a time.** The job's branch is `articles/sync`. While a PR from it is open, a run does nothing:
   tomorrow's post waits until I merge or close today's.
8. **Member-only or truncated posts** (the feed gives only a snippet) are not added. The PR or issue says to use the
   zip for them.
9. **A practice run without a new post.** A manual run takes `pretend_new: <slug>`. It treats that existing article
   as new and opens a PR titled "[Practice] New article: …" from its own branch, which I close.
10. **Optional LangSmith traces** (added 2026-12-01). When `LANGSMITH_API_KEY` is set (a secret) and `LANGSMITH_TRACING_V2` is "true", the sync's OpenAI calls are traced to the LangSmith project in `LANGSMITH_PROJECT` (`personal-website`, shared with Ask Titus). Each article is one root run named `articles-sync · <slug>`, tagged `articles-sync`, with metadata `{ run: "sync" | "practice" }`. Tracing is off when either is missing and never changes the exit code or the status file.

## Non-goals

- Edits to old posts (the zip covers them).
- Joint articles (still saved by hand).
- Re-drafting existing notes or themes.
- Running `npm run eval:writing`.
- Changing Ask Titus's prompt or tools.
- Notifying me beyond GitHub's own PR and issue notifications.

## Anti-goals (a failure even if it works)

- **A post appears on the site without my merge.** Nothing here may commit to `main`.
- **An outage looks like "nothing new".** A blocked feed, a failed draft or a library tree that grows past
  `TREE_MAX_CHARS` must open an issue (or a draft PR), never just turn a run red.
- **Duplicates:** the same post added twice, or the same PR opened every day.

## Approaches considered

- **The feed, read by a scheduled GitHub Action, drafting with a capped key (chosen).** It is fully automatic, and
  the key's spend can't exceed the cap.
- **The Action only saves the post and opens a PR; I draft on my laptop.** No key on GitHub, but one command per
  article. Titus preferred the key.
- **Draft with the Claude token the issue agent already uses.** No new key, but a different model would write the
  new notes than wrote the other 65.
- **Reading the feed on Vercel instead.** This is the fallback, used only if Medium blocks GitHub's runners.

## Left to the builder

- How the feed XML is parsed (no new dependency is needed).
- How the build script is split so that both scripts share its parsing and drafting.
- The exact wording of the PR body and the issue.
