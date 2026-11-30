# Articles That Update Themselves: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A daily GitHub Action reads my Medium RSS feed. For each post the site doesn't have yet, it drafts the notes and opens a PR. Merging the PR is the review.

**Architecture:**
- The build script's parsing and drafting move into `scripts/articles/`, so two scripts can share them:
  - `build-articles.ts`, the full rebuild from the zip.
  - A new `sync-articles.ts`, which adds posts from the feed.
- Feed posts are saved in `content/feed-posts/`, so a full rebuild keeps them.
- A workflow runs the sync script and either opens a PR or opens an issue.

**Tech Stack:** Node 24, TypeScript run with `tsx`, Jest, the `openai` SDK (already used), turndown and domino (already used), GitHub Actions with `gh`.

**Spec:** `docs/superpowers/specs/2026-11-30-articles-sync-design.md`

## Global Constraints

- Branch `feat/articles-sync` from `main`. Never merge; Titus merges. `gh` fails in your sandbox, so ask Titus to run any `gh` command.
- No new npm dependencies.
- Feed URL: `https://medium.com/feed/@tituslhy`. Corpus URL form: `https://medium.com/@tituslhy/<slug>`, with no query string. Match posts by post id: the hex after the last `-` in the slug, which is the same as the end of the feed's `guid` (`https://medium.com/p/<id>`).
- Drafting uses the existing prompts, `MODEL` and `MIN_WORDS` (300) unchanged.
- **Review flags.**
  - The sync writes `reviewed: true` only for the articles it adds: their note and their entry in the themes file's `reviewed` map.
  - It never touches `themesReviewed` or any other article.
- **The secret** is named `OPENAI_API_KEY` (a separate, capped OpenAI project key; renamed from `OPENAI_API_KEY_ARTICLES` on 2026-12-01). In the workflow it is mapped to the env `OPENAI_API_KEY`, and only on the sync step.
- **Nothing is committed to `main` by the workflow.**
  - Sync branch: `articles/sync`.
  - Practice-run branch: `articles/practice-<run id>`.
- **Labels:** `new-article` goes on PRs; `articles-sync` goes on failure issues.
- Don't run `npm run eval:writing` or `npm run tour:record`. Don't touch Vercel settings.
- Tests go through the **unit-test-writer** agent (CLAUDE.md). Test files sit beside their source, as `scripts/check-links.test.ts` does.

## Review Focus

1. **A post already in the corpus whose feed link is in a different form** (`mitb-for-all/…?source=rss…`) is not added again. Match on post id.
2. **A truncated or member-only feed item** is not added. It is listed in the summary as "needs the zip". A feed item is truncated if its HTML contains `medium-feed-snippet` or "Continue reading on Medium".
3. **A second run while the sync PR is open** does nothing. There is never a second PR and never a force-push over edits Titus made on the branch.
4. **A failure exits non-zero and writes nothing:**
   - a drafting call fails;
   - the library tree goes over `TREE_MAX_CHARS`;
   - the feed answers with something other than 200, or with zero items.

   The workflow turns any of these into an `articles-sync` issue.
5. **A bad `pretend_new` value** fails with a clear message before any OpenAI call: not matching `^[a-z0-9-]+$`, or not in the corpus, or not in the feed. The value reaches the shell only through `env`, never through `${{ }}` inside `run:`.

---

### Task 0: Branch and hand-off docs

- [ ] Run `git checkout -b feat/articles-sync main`.
- [ ] Commit the spec and this plan. They are uncommitted in the working tree.

```bash
git add docs/superpowers/specs/2026-11-30-articles-sync-design.md docs/superpowers/plans/2026-11-30-articles-sync.md
git commit -m "docs: spec and plan for articles that update themselves"
```

### Task 1: Spike: can GitHub's runners read the feed?

**Files:** Create `.github/workflows/articles-sync.yml`. It is temporary in this form; Task 6 replaces it.

- [ ] Write a workflow triggered by `push` on `feat/articles-sync`, with `permissions: contents: read`. It has one job that runs:
  `curl -sS -A "IntroducingTitus articles sync (+https://introducing-titus.vercel.app)" -o feed.xml -w '%{http_code} %{size_download}\n' https://medium.com/feed/@tituslhy`
  and then prints `grep -c '<item>' feed.xml`.
- [ ] Commit and push.
- [ ] **Stop and message me and Titus.** Ask Titus to open the run in the repo's Actions tab and paste the two lines it printed.
  - Expected: `200` with about 300 KB, and `10` items. In that case, continue.
  - Anything else (403, a Cloudflare page, 0 items): stop. Reading the feed on Vercel is a design change, and I'll come back with it.

### Task 2: Move parsing and drafting into shared modules (no behaviour change)

**Files:**
- Create `scripts/articles/parse.ts`.
- Create `scripts/articles/draft.ts`.
- Modify `scripts/build-articles.ts`.

**Interfaces (Produces):**
- `parse.ts` exports:
  - `type Parsed`, `type Meta`
  - `assemble(meta: Meta, bodyHtml: string): Parsed | { skip: string }`
  - `parsePost(file: string, html: string)`
  - `parseSavedPage(html: string)`
  - `postId(url: string): string`
  - `MIN_WORDS`
- `draft.ts` exports:
  - `type Note`, `type Notes`
  - `draftNote(openai, a)`, `draftSectionNotes(openai, a, sections, keys)`, `draftThemes(openai, articles)`, `assignThemes(openai, article, themes)`
  - `sortKeys`, `sortRecord`

  All bodies, prompts and schemas move verbatim.

Steps:
- [ ] Move the code. `build-articles.ts` keeps `main()`, the file I/O and the gate, and imports the rest.
- [ ] Verify there is no behaviour change. Titus's zip is at `resources/medium-export.zip` in this working tree.
  - Run `npm run articles:build -- --no-draft`, then `git status --short content/`.
  - Expected: nothing changed.
  - If the zip is missing, stop and ask Titus.
- [ ] Run `npx tsc --noEmit`. Expected: clean.
- [ ] Commit: `refactor(articles): share parsing and drafting between build scripts`.

### Task 3: Read the feed, proven on the 10 posts already in the corpus

**Files:**
- Create `scripts/articles/feed.ts`.
- Create the fixture `scripts/articles/fixtures/medium-feed-2026-11-30.xml`. Fetch it with the curl line from Task 1.
- Test: `scripts/articles/feed.test.ts`.

**Interfaces (Produces):**
- `type FeedPost = { id: string; url: string; title: string; publishedAt: string; html: string }`
  - `url` is the corpus form.
  - `publishedAt` is the ISO string from `pubDate`.
  - `html` is the raw `content:encoded`.
- `FEED_URL`, and `parseFeed(xml: string): FeedPost[]`. Items are parsed from `<item>` blocks with CDATA; no XML dependency.
- `isTruncated(post: FeedPost): boolean`
- `parseFeedPost(post: FeedPost): Parsed | { skip: string }`. It returns `{ skip: "truncated (member-only?)" }` when truncated. It then:
  1. takes a leading `<h4>` (the very first element only) as the subtitle and removes it from the body;
  2. cuts the trailing tracking `<img …/_/stat?…>` and the final `<hr><p>… originally published in …</p>`;
  3. sets `cover: coverFromBody(html)`;
  4. calls `assemble`.

  It must not produce a `publication`.

Steps:
- [ ] Hand the unit-test-writer these tests, which must fail first:
  - `parseFeed` on the fixture returns 10 posts, each `id` matching `/^[0-9a-f]{8,}$/`, and each `url` starting `https://medium.com/@tituslhy/` with no `?`.
  - **Golden match:** for each of the 10 feed posts, the entry in `content/articles.json` whose slug ends in `-<id>` exists, and `parseFeedPost(post)` against it has:
    - identical `slug`, `url`, `title`, `outline`, `cover?.src`;
    - `splitSections(body).map(s => s.key)` identical;
    - `publishedAt` equal to the second;
    - `words` within ±2%;
    - no `publication` key.
  - A post whose html contains `class="medium-feed-snippet"` is skipped as truncated.
  - A post under 300 words is skipped as short.
- [ ] Implement until they pass.
  - If a field can't match the export after a fair try (say a code-block or list difference changes `words` by more than 2%), **stop and message me with the field, the post and the diff**.
  - Don't loosen the test yourself.
- [ ] Run `npx jest scripts/articles/feed.test.ts`. Expected: PASS.
- [ ] Commit: `feat(articles): parse the Medium feed, matched against the export`.

### Task 4: The build reads feed posts and never drops an article silently

**Files:**
- Modify `scripts/build-articles.ts`.
- Create `content/feed-posts/.gitkeep`.

Steps:
- [ ] Read `content/feed-posts/*.json` (each a `FeedPost`) through `parseFeedPost`, as a third source after the export and the joint articles.
  - On a slug that already came from the export or a joint article, skip the feed one and count it ("N feed posts already in the export").
  - A duplicate between export and joint still fails, as today.
- [ ] **Drop guard.** Before writing, compare against the current `content/articles.json`. Any slug there that is missing from `articles` fails the build with the list: "would drop N article(s): … Is the zip older than the corpus? Pass --allow-drop to drop them." Add `--allow-drop` to the header comment.
- [ ] Move the pure parts into exported functions in `scripts/articles/parse.ts`, so they can be tested:
  - `mergeSources(exported: Parsed[], feed: Parsed[]): { parsed: Parsed[]; feedDuplicates: number }`
  - `droppedSlugs(current: { slug: string }[], next: { slug: string }[]): string[]`
- [ ] Unit-test-writer tests:
  - `mergeSources` keeps the export's copy on a clash and counts it.
  - `droppedSlugs` returns exactly the missing slugs and `[]` when none are missing.
- [ ] Re-run `npm run articles:build -- --no-draft`. Expected: content unchanged (no feed posts exist yet).
- [ ] Commit: `feat(articles): the build keeps feed posts and refuses silent drops`.

### Task 5: The sync script

**Files:**
- Create `scripts/sync-articles.ts`.
- Create `scripts/articles/sync.ts` (the pure core).
- Add `"articles:sync": "node --env-file-if-exists=.env.local --import tsx scripts/sync-articles.ts"` to `package.json`.
- Test: `scripts/articles/sync.test.ts`.

**Interfaces (Produces):**
- `type Drafter = { note(a: Parsed): Promise<Note>; sections(a: Parsed, sections: Section[], keys: string[]): Promise<Record<string,string>>; theme(a: ThemeInput, themes: Theme[]): Promise<string[]> }`. The CLI builds it from `draft.ts` with a real `OpenAI`; tests pass a fake.
- `syncArticles(input: { feed: FeedPost[]; corpus: Article[]; notes: Notes; themes: Themes; drafter: Drafter; pretendNew?: string }): Promise<SyncResult>`
- `type SyncResult = { added: Article[]; skipped: { title: string; reason: string }[]; corpus: Article[]; notes: Notes; themes: Themes; feedFiles: Record<string, FeedPost> }`
  - `feedFiles` maps slug to post.
  - `corpus` is sorted newest first, as the build does.
  - It throws on a drafting failure, or when `renderWritingTree` exceeds `TREE_MAX_CHARS`.
  - With `pretendNew`, that slug is first removed from the in-memory corpus, notes and themes. It throws if the slug is invalid or not present in both the corpus and the feed.
- `prSummary(result: SyncResult, themes: Themes): string` returns the PR body in Markdown. For each added article it gives:
  - the linked title, date, words, desk name, summary, keywords, and the section notes as a list;
  - then the skipped list;
  - then: "Merging approves these notes and the desk. To change one, edit `content/article-notes.json` or `content/article-themes.json` on this branch first."
- **CLI flags:**
  - `--feed <file>` reads a saved feed instead of fetching it.
  - `--pretend-new <slug>`.
  - `--summary <path>` is written only when something was added.
- **CLI output:**
  - It fetches with the Task 1 user agent. A non-200 response or 0 items exits 1 with a message.
  - When something was added, it writes `content/articles.json`, `content/articles-meta.json`, `content/article-notes.json`, `content/article-themes.json` and `content/feed-posts/<slug>.json`, in the formats the build writes.
  - If nothing is new, it prints `Nothing new in the feed.` and exits 0.

Steps:
- [ ] Unit-test-writer tests against the fixture, with a fake drafter:
  - The 10 known posts give `added: []`, and the drafter is never called.
  - Removing one post from the corpus adds exactly that one:
    - its note and theme have `reviewed: true`;
    - `themesReviewed` and the other articles' flags are unchanged;
    - `corpus` stays sorted.
  - `pretendNew: "your-ai-agent-needs-a-bouncer-f115d5ddac55"` behaves the same way.
  - `pretendNew: "nope"` and `"../x"` throw before the drafter is called.
  - A drafter that rejects makes `syncArticles` throw.
  - A drafter whose themes push the tree past `TREE_MAX_CHARS` makes it throw.
  - `prSummary` contains the title, the desk name and the merge sentence.
- [ ] Implement until they pass.
- [ ] Do a local dry run with no OpenAI spend: `npm run articles:sync -- --feed scripts/articles/fixtures/medium-feed-2026-11-30.xml`. Expected: `Nothing new in the feed.` and `git status --short content/` empty.
- [ ] Commit: `feat(articles): npm run articles:sync adds new posts from the feed`.

### Task 6: The workflow

**Files:** Replace `.github/workflows/articles-sync.yml`.

- [ ] Triggers:
  - `schedule: - cron: "17 0 * * *"` (08:17 Singapore).
  - `workflow_dispatch` with the input `pretend_new` (string, optional, described as "Practice run: treat this existing article slug as new").
- [ ] Set `permissions: { contents: write, pull-requests: write, issues: write }` and `concurrency: articles-sync`.
- [ ] Steps:
  1. Checkout, `setup-node@v4` (node 24, npm cache), `npm ci --ignore-scripts`, as `link-check.yml` does.
  2. **Real runs only (no `pretend_new`):** if `gh pr list --head articles/sync --state open` finds a PR, print "Waiting on #N" and end the job successfully.
  3. Sync with `env: OPENAI_API_KEY: ${{ secrets.OPENAI_API_KEY }}` and `PRETEND: ${{ inputs.pretend_new }}`. Run `npm run articles:sync -- --summary "$RUNNER_TEMP/pr-body.md"`, adding `--pretend-new "$PRETEND"` only when it is set.
  4. If the summary exists, run `npm test` and `npm run build`. Record whether both passed; do not stop the job on failure.
  5. Commit as `github-actions[bot]` (`41898783+github-actions[bot]@users.noreply.github.com`) to `articles/sync`, or `articles/practice-${{ github.run_id }}` on a practice run. Push.
  6. Run `gh label create new-article --force`, then `gh pr create --base main --label new-article --body-file "$RUNNER_TEMP/pr-body.md"`:
     - title "New article: <first title>" (adding " and N more" when there are several);
     - "[Practice] " in front on practice runs;
     - `--draft` plus a "Tests or build failed: <run link>" line at the top of the body when step 4 failed.
  7. `if: failure()`: create or comment on the open `articles-sync` issue, in the same way as `link-check.yml`. Include the run link and say that nothing was added.
- [ ] **A used-up OpenAI budget is handled quietly, not as a failure.** Titus asked for this on 2026-11-30.
  - **The sync script:** when a drafting call is refused for money (HTTP 429 with code `insufficient_quota`, or a billing or budget-limit error), it catches the error. It writes nothing, prints `OpenAI budget for the articles key is used up; nothing added, will retry next run.`, writes `budget_exhausted` to the file given by a new `--status <path>` flag, and **exits 0**. Every other drafting error still exits 1.
  - **The workflow** passes `--status "$RUNNER_TEMP/sync-status"`.
    - **On `budget_exhausted`:** if no open issue labelled `articles-budget` exists, open one: "The OpenAI budget for the articles key is used up. Raise its cap in the OpenAI dashboard, or wait for next month. Nothing was added, and each daily run retries quietly." If one is already open, do nothing, so there are no daily comments. The run stays green, and no PR is opened.
    - **On any successful sync** (something added, or nothing new): close any open `articles-budget` issue, with the comment "The budget is back; the sync is running again."
    - Create the label with `gh label create articles-budget --force`.
  - **Tests** (unit-test-writer):
    - A drafter rejecting with an `insufficient_quota` error makes the CLI exit 0, write `budget_exhausted`, and leave `content/` untouched.
    - A drafter rejecting with any other error still exits 1.
    - The workflow test asserts that the `articles-budget` issue step is guarded by the status file and not by `failure()`.
- [ ] Put a header comment on the workflow, matching the style of `link-check.yml`: what it does, what the secret is, and how to do a practice run.
- [ ] `__tests__/issue-agent-workflow.test.ts` shows how this repo tests a workflow file. Ask the unit-test-writer for `__tests__/articles-sync-workflow.test.ts`, asserting that:
  - there is no `${{ inputs` inside any `run:`;
  - the secret is used only in the sync step;
  - the open-PR check is skipped on practice runs;
  - there is a `failure()` step.
- [ ] Commit: `ci(articles): daily Medium feed sync opens a PR or an issue`.

### Task 6b: Article 66 reaches every page (added 2026-11-30, at Titus's request)

Audit result: almost everything already derives from `content/articles.json`, `content/articles-meta.json` and `content/article-themes.json`:
- the counts in `lib/content.ts`;
- the Writing page (`lib/writing-paper.ts`);
- the library tree in Ask Titus's prompt;
- the MCP tools;
- `/llms.txt`.

The one hand-kept number is `BLOCKCHAIN_ARTICLE_COUNT = 8` (`lib/content.ts:58`), which feeds Ask Titus's prompt ("{{BLOCKCHAIN_ARTICLE_COUNT}} of them on blockchain").

**Files:** Modify `lib/content.ts`. Test `lib/content.test.ts`.

- [ ] **Derive the blockchain count.** `BLOCKCHAIN_ARTICLE_COUNT` becomes the number of entries in `content/article-themes.json` `assignments` whose first theme is `blockchain`. Unit-test-writer tests:
  - It equals 8 with today's file.
  - `components/front/no-hardcoded-stats.test.ts` (or a sibling test) fails if `lib/content.ts` assigns a numeric literal to any `*_COUNT` export.
- [ ] **Rehearse article 66 end to end, with no OpenAI or Jev spend.** Use a throwaway script in your scratchpad; never commit it.
  1. Build a synthetic `FeedPost`:
     - title "Rehearsal: article sixty-six"
     - id `abcdef123456`, slug `rehearsal-article-sixty-six-abcdef123456`
     - published now
     - at least 400 words, two `<h3>` headings and one `<figure><img src="https://cdn-images-1.medium.com/max/1024/x.png"></figure>`
  2. Run `syncArticles` with a fake drafter. The theme it returns is `["blockchain"]`.
  3. Write the content files exactly as the CLI does.
  4. `npm run build && PORT=3066 npm start`, then check each of these, using `curl` plus small `tsx` snippets that call the library functions directly (no MCP key and no network calls needed):
     - [ ] `/`: wherever the count shows, it now reads 66.
     - [ ] The `<meta name="description">` on `/` reads 66.
     - [ ] `/writing`: the rehearsal title appears in the 2026 edition, under the Blockchain desk, and the page's count reads 66.
     - [ ] `/about` and `/colophon`: every place that shows the count reads 66.
     - [ ] `/llms.txt` lists the rehearsal article.
     - [ ] MCP: `browseWriting()` lists it, and `readArticle("rehearsal-article-sixty-six-abcdef123456")` returns its text.
     - [ ] Ask Titus: the built system prompt (from `lib/copilot-prompt.ts`) contains "66" articles and "9 of them on blockchain", and the library tree in it includes the rehearsal title.
  5. Put everything back:
     - Stop the server.
     - `git checkout -- content/` and remove only `content/feed-posts/rehearsal-article-sixty-six-abcdef123456.json`.
     - `git status --short content/` must be empty.
  6. Send me the checklist with ✅/❌ and the line of output behind each item.
- [ ] Commit (only the `lib/content.ts` change and its tests): `fix(content): derive the blockchain article count from the themes`.

### Task 7: Docs, full checks, hand-back

- [ ] Docs:
  - `CLAUDE.md`, the line "Corpus: `npm run articles:build` from `resources/medium-export.zip`.": add that new posts arrive daily as a PR from `articles-sync.yml` (merging approves the drafted notes), and that the zip remains the full refresh.
  - `scripts/build-articles.ts` header: replace "Re-run whenever I publish…" with the same point, plus `content/feed-posts/`.
  - `lib/articles.ts` comment: say the corpus comes from the export *and the feed*.
- [ ] Run `npm run lint`, `npm test` and `npm run build`. Expected: 0 errors, all suites pass, build green.
- [ ] Commit: `docs(articles): the feed sync`.
- [ ] Push. Ask Titus to open the PR (`gh pr create --base main --head feat/articles-sync`). Write the body to the scratchpad, in plain English, ending with Titus's after-merge steps:
  1. Create an OpenAI project with a USD 2 monthly budget and a key in it.
  2. `gh secret set OPENAI_API_KEY`
  3. Actions → "Articles sync" → Run workflow, with `pretend_new` = `your-ai-agent-needs-a-bouncer-f115d5ddac55`.
  4. Check the "[Practice]" PR, then close it and delete its branch.
- [ ] Message me for review. Don't merge.
