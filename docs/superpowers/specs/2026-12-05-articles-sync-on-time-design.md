# Articles sync, on time

Date: 2026-12-05. Status: approved by Titus in conversation 2026-12-05. A short design; it extends
`2026-11-30-articles-sync-design.md`.

## Why

The articles sync (`.github/workflows/articles-sync.yml`) is meant to run at 08:17 Singapore, so a new post's PR
is waiting by 9am. GitHub doesn't keep that time. Its scheduled runs have started between about 1 and 21 hours late:

| Run (scheduled) | Started (SGT) |
|---|---|
| #3 | Dec 2, 00:16 |
| #4 | Dec 3, 05:41 |
| #5 | Dec 4, 09:12 |
| Dec 5 | not started by 10:03 (run #6 was started by hand) |

GitHub documents that `schedule` runs can be delayed or dropped under load. Runs started through the API
(`workflow_dispatch`) start within seconds.

**Success:** on almost every day, a new post's PR is open by about 08:35 Singapore.

## What changes

A Vercel scheduled job at 08:17 Singapore asks GitHub to start Articles sync, the same thing as tapping Run
workflow. The workflow itself doesn't change.

- **Schedule.** Static, in a new `vercel.json`: `"articles-sync": { "schedule": "17 8 * * *", "timezone":
  "Asia/Singapore", "function": <the route's build output path> }`. Vercel's free plan starts it within 15 minutes
  (jitter is always 15 there), so by 08:32.
- **Function.** A new route, `app/api/articles-sync/route.ts`, `export const POST = handleSchedule(...)` from
  `@vercel/schedules` (a new dependency). It has the `schedule/v1beta` trigger and no other. Vercel takes the route
  out of public routing: on the preview, `/api/articles-sync` answers 404 while the POST-only `/api/fit` answers 405
  (checked 2026-12-05). `handleSchedule` only checks the shape of the scheduler's CloudEvent headers (400 without
  them); it is not authentication, so the privacy rests on the missing public route.
- **Dispatch.** `POST https://api.github.com/repos/tituslhy/IntroducingTitus/actions/workflows/articles-sync.yml/dispatches`
  with `{"ref":"main"}` and no inputs (a real run, never a practice one). GitHub answers 204.
- **Token.** A fine-grained GitHub token Titus makes: this repository only, permission **Actions: Read and write**,
  nothing else, and no expiry (Titus's call, 2026-12-05: the worst it can do if it leaks is start, cancel or
  re-run this repo's workflows). It lives in Vercel as `GITHUB_DISPATCH_TOKEN`, Production only, marked
  Sensitive. It's never logged. Made and stored 2026-12-05.
- **The GitHub cron stays** as the backup. Whichever run is second finds the open PR ("Waiting on #N") or nothing
  new, and stops. Running twice a day costs nothing: the sync calls OpenAI only for a post that is new.
- **Logging.** One line per run: `{ event: "articles_sync_trigger", ok, status, ms }`. On failure (no token, or
  GitHub not answering 204) it logs, then throws, so the run shows as failed in Vercel's Schedules history. Vercel
  doesn't retry it; the GitHub cron covers that day.
- **Tests** (the unit-test-writer agent): the token missing, GitHub answering 204, GitHub answering an error, and
  that the token never reaches a log line.

## Approaches

1. **Vercel schedule → GitHub's API (chosen).** It's small (a route, a config file, a package) and keeps the sync,
   its tests and its PR in GitHub, where they already work.
2. **Move the whole sync onto Vercel.** This needs the tests, build, commit and PR rebuilt in a function, for no
   gain in timing.
3. **An outside cron service calling GitHub.** Puts the token with a third party.

## Non-goals and anti-goals

- No change to `articles-sync.yml`. In particular the `schedule:` line stays.
- No public way to start a sync. The route has no public URL (404); only Vercel's scheduler reaches it.
- Not a failure if it stays quiet: a missed Vercel run means "later that day" (the GitHub cron), never "never".

## Rollout

1. Build and test on `feat/articles-sync-on-time`. The preview deploy doesn't run it, because Vercel starts new
   schedules inactive in Preview.
2. Done 2026-12-05: Titus made the token and added `GITHUB_DISPATCH_TOKEN` to Vercel (Production).
3. Merge after today's GitHub scheduled run has been seen.
4. Check with `vercel schedules invoke articles-sync` once, and then the next morning's run. After a week, compare
   the Schedules history with the GitHub run start times and the PR open time.

## Left to the builder

- **The build output path** for the `function` field. Next.js may not put this route at `api/articles-sync`. Run
  `vercel build` and look in `.vercel/output/functions`. If Next.js can't give the route its own function with the
  `schedule/v1beta` trigger, fall back to a `path` target (`/api/articles-sync`, `POST`) that checks `CRON_SECRET`.
  That fallback needs a second variable, so it comes back to Titus.
- The key under `functions` in `vercel.json` (`app/api/articles-sync/route.ts`).
- If the token is ever deleted or revoked, the GitHub cron still runs; the Vercel run shows as failed.
