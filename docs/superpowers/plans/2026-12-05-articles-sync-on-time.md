# Articles sync on time: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Vercel schedule at 08:17 Singapore starts the GitHub workflow `articles-sync.yml` through GitHub's API, so a new post's PR is open by about 08:35.

**Architecture:** The logic goes in `lib/articles-sync-trigger.ts`, a plain function that takes the token and `fetch` as arguments so tests can pass fakes. `app/api/articles-sync/route.ts` wraps it in `handleSchedule` from `@vercel/schedules`. `vercel.json` declares the schedule and gives the route's function the `schedule/v1beta` trigger. The workflow file isn't touched.

**Tech Stack:** Next.js 16 App Router route, `@vercel/schedules` (new dependency), Jest 30, GitHub REST `workflow_dispatch`.

**Spec:** `docs/superpowers/specs/2026-12-05-articles-sync-on-time-design.md`

## Global Constraints

- `.github/workflows/articles-sync.yml` is **not modified**, not even its comments. A change there re-registers GitHub's schedule.
- Schedule name `articles-sync` (keep it stable: renaming resets history), cron `17 8 * * *`, timezone `Asia/Singapore`, no `jitter` key (Hobby is always 15).
- Dispatch: `POST https://api.github.com/repos/tituslhy/IntroducingTitus/actions/workflows/articles-sync.yml/dispatches`, body exactly `{"ref":"main"}` (no `inputs`), success is status **204** only.
- Token from `process.env.GITHUB_DISPATCH_TOKEN`. Never in a log line, an error message or a thrown error.
- One log line per run: `console.log(JSON.stringify({ event: "articles_sync_trigger", ok, status, ms }))`, plus `reason` when not ok. `reason` is one of `"no_token" | "github_error" | "network_error"`.
- Not ok → the route throws `new Error("articles sync trigger failed: <reason>")` (with no token in it), so the run shows as failed in Vercel.
- Test work goes to the **unit-test-writer** agent (CLAUDE.md). The test names and assertions below are its brief.

## Review Focus

1. **A plain POST from the internet** to `/api/articles-sync` must not dispatch. Expect 400 and no `fetch` call (Task 2 test).
2. **GitHub hangs:** the fetch must time out, because a hung function holds the run open. Use `AbortSignal.timeout(10_000)` and map it to `network_error` (Task 1 test).
3. **GitHub answers 200 or 201 instead of 204,** or 401 or 404 from a revoked token or a renamed file. Anything but 204 is `github_error`, with the status logged (Task 1 test).
4. **An empty or whitespace token** (pasted badly into Vercel) counts as `no_token` and calls nothing (Task 1 test).
5. **The token leaking into output:** neither the log line nor the thrown error contains the token (Tasks 1 and 2 tests).

---

### Task 1: The dispatch function

**Files:**
- Create: `lib/articles-sync-trigger.ts`
- Test: `lib/articles-sync-trigger.test.ts` (`@jest-environment node` docblock, like `lib/mcp-auth.test.ts`)

**Interfaces:**
- Produces:
  ```ts
  export type TriggerResult =
    | { ok: true; status: 204; ms: number }
    | { ok: false; status: number | null; ms: number; reason: "no_token" | "github_error" | "network_error" };
  export const DISPATCH_URL: string; // the URL in Global Constraints
  export async function triggerArticlesSync(opts?: {
    token?: string;              // default process.env.GITHUB_DISPATCH_TOKEN
    fetchImpl?: typeof fetch;    // default global fetch
    now?: () => number;          // default Date.now, for ms
  }): Promise<TriggerResult>;    // never throws; logs exactly one line
  ```

- [ ] **Step 1: Have unit-test-writer write the failing tests** in `lib/articles-sync-trigger.test.ts`:
  - `dispatches main with the token and returns ok on 204`: the fake fetch is called once with `DISPATCH_URL`, method `POST`, `JSON.parse(body)` deep-equals `{ ref: "main" }`, and headers `Authorization: "Bearer <token>"`, `Accept: "application/vnd.github+json"`, `X-GitHub-Api-Version: "2022-11-28"`, and a `User-Agent`. Result `{ ok: true, status: 204 }`.
  - `no token → no_token, fetch not called` for `undefined`, `""` and `"   "`.
  - `non-204 → github_error with the status`, for 200, 401, 404 and 422.
  - `fetch rejects → network_error, status null`, for a thrown `TypeError` and an `AbortError`/`TimeoutError`.
  - `passes an abort signal`: the init carries a `signal` (`AbortSignal`).
  - `logs one JSON line per call`: spy on `console.log`. Exactly one call, and it parses to `{ event: "articles_sync_trigger", ok, status, ms }` (+ `reason` when not ok). The raw string doesn't contain the token, in every case above.
  - `ms` comes from `now()`: with a fake `now` returning 1000 then 1250, `ms === 250`.
- [ ] **Step 2:** Run `npx jest lib/articles-sync-trigger.test.ts`. Expect FAIL (module not found).
- [ ] **Step 3: Implement `triggerArticlesSync`** in `lib/articles-sync-trigger.ts`. Trim the token, then `fetchImpl(DISPATCH_URL, { method: "POST", headers, body: JSON.stringify({ ref: "main" }), signal: AbortSignal.timeout(10_000) })`, catching rejections as `network_error`. Add a short header comment in the house style: what it does, that the GitHub cron is the backup, and that the token is never logged.
- [ ] **Step 4:** Run `npx jest lib/articles-sync-trigger.test.ts`. Expect PASS.
- [ ] **Step 5:** Commit: `feat(articles): dispatch the articles sync through GitHub's API`.

### Task 2: The scheduled route and its config

**Files:**
- Create: `app/api/articles-sync/route.ts`
- Create: `vercel.json`
- Modify: `package.json` / `package-lock.json` (`npm i @vercel/schedules`, pin the exact version like the MCP packages)
- Test: `app/api/articles-sync/route.test.ts`, or wherever the existing route tests live. If none exist, put it beside the route with `@jest-environment node`.

**Interfaces:**
- Consumes: `triggerArticlesSync(): Promise<TriggerResult>` from Task 1.
- Produces: `export const POST` (the route), and the schedule `articles-sync`.

- [ ] **Step 1: Have unit-test-writer write the failing route tests.**
  - `a plain POST is refused`: `POST(new Request("https://x/api/articles-sync", { method: "POST" }))` gives status 400, and the mocked `triggerArticlesSync` is not called.
  - `a schedule run that fails throws without the token`: build a request the way `handleSchedule` accepts one. Read `node_modules/@vercel/schedules` for the headers/body it checks, or mock `handleSchedule` to call the handler directly if a real one can't be built. Mock `triggerArticlesSync` to return `{ ok: false, reason: "github_error", status: 401, ms: 5 }`. The run rejects or ends 5xx, and the error text has `github_error` and not the token.
  - `a schedule run that succeeds ends 200`.
  - If Jest can't load `@vercel/schedules` (ESM), add it to `transformIgnorePatterns` exceptions in `jest.config`, or mock it in this test only. Say which in the commit.
- [ ] **Step 2:** Run the route test. Expect FAIL.
- [ ] **Step 3: Implement the route.** `export const POST = handleSchedule(async () => { const r = await triggerArticlesSync(); if (!r.ok) throw new Error(\`articles sync trigger failed: ${r.reason}\`); })`. Add a header comment: Vercel's scheduler is the only caller, anything else gets 400, and the GitHub cron is the backup.
- [ ] **Step 4: Write `vercel.json`:**
  ```json
  {
    "$schema": "https://openapi.vercel.sh/vercel.json",
    "functions": {
      "app/api/articles-sync/route.ts": { "experimentalTriggers": [{ "type": "schedule/v1beta" }] }
    },
    "schedules": {
      "articles-sync": { "schedule": "17 8 * * *", "timezone": "Asia/Singapore", "function": "<build output path>" }
    }
  }
  ```
- [ ] **Step 5: Find the build output path.** Run `vercel build` (after `vercel pull --yes --environment=preview` if it asks; never print env values) and list `.vercel/output/functions`. Put the route's function path, without `.func`, into `"function"`. If `vercel build` can't run in the sandbox, push the branch and read the preview build log instead. Vercel rejects a bad `function` path at build time. **Stop and report to Titus, without improvising, if:**
  - the route doesn't get its own function, or
  - Vercel refuses the trigger on a Next.js route.

  The fallback (a `path` target with `CRON_SECRET`) needs his say.
- [ ] **Step 6:** Run `npm test && npm run lint && npm run build`. Expect all green.
- [ ] **Step 7:** Commit: `feat(articles): a Vercel schedule starts the articles sync at 08:17 Singapore`.

### Task 3: Prove it on the preview, then document

**Files:**
- Modify: `CLAUDE.md`. In the Copilot section's "new posts arrive daily as a PR from `articles-sync.yml`", add that a Vercel schedule (`vercel.json`, `app/api/articles-sync`) starts it at 08:17 SGT, with GitHub's cron as the backup.

- [ ] **Step 1:** Push `feat/articles-sync-on-time`. The preview build must be green.
- [ ] **Step 2:** Run `vercel schedules inspect articles-sync --git-branch feat/articles-sync-on-time --json`. Expect the schedule to exist, be inactive, and use cron `17 8 * * *`, `Asia/Singapore`.
- [ ] **Step 3: Wiring check, no dispatch.** Run `vercel schedules invoke articles-sync --git-branch feat/articles-sync-on-time` (enable it `--for 15m` first if invoke requires it). The token is Production-only, so the expected outcome is a **failed** execution whose log line is `{"event":"articles_sync_trigger","ok":false,"status":null,...,"reason":"no_token"}`. That proves Vercel reaches the function. Confirm with `vercel schedules executions list articles-sync --git-branch feat/articles-sync-on-time` and the runtime log. Confirm at `api.github.com/.../actions/workflows/articles-sync.yml/runs` that no new run appeared.
- [ ] **Step 4:** Check that `curl -X POST https://<preview-url>/api/articles-sync` gets 400. Preview deployment protection may answer 401 first, and that's fine too.
- [ ] **Step 5:** Update CLAUDE.md as above, then commit `docs: the articles sync starts from a Vercel schedule`.
- [ ] **Step 6:** Open the PR to `main`. **Don't merge.** Titus merges after he has seen today's GitHub scheduled run.

**After merge (Titus and the reviewer, not the implementer):** run `vercel schedules invoke articles-sync` in production once. Expect a GitHub run with `event: workflow_dispatch` within a minute, which finds nothing new or waits on an open PR. Then check the next 08:17 run, and after a week compare the Schedules history with the GitHub run start times.
