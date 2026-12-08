// ---------------------------------------------------------------------------
// Starts the articles sync (.github/workflows/articles-sync.yml) on time.
//
// A Vercel schedule (app/api/articles-sync/route.ts) calls this at 08:17
// Singapore. It asks GitHub to run the workflow on main, the same thing as
// tapping "Run workflow". GitHub's own 08:17 cron stays as the backup: if this
// fails, the sync still runs later that day.
//
// Never throws. Logs exactly one line per call. The token
// (GITHUB_DISPATCH_TOKEN) never reaches a log line or an error.
// ---------------------------------------------------------------------------

export const DISPATCH_URL =
  "https://api.github.com/repos/tituslhy/IntroducingTitus/actions/workflows/articles-sync.yml/dispatches";

/**
 * Sent as the workflow's `source` input, so the run is titled
 * "Articles sync · Vercel schedule" (the workflow's run-name). GitHub still
 * lists it as "Manually run by" the token's owner. The workflow must declare
 * this input: GitHub refuses a dispatch carrying an input it doesn't know.
 */
export const DISPATCH_SOURCE = "vercel";

/** How long GitHub gets to answer before the call counts as a network error. */
const TIMEOUT_MS = 10_000;

export type TriggerResult =
  | { ok: true; status: 204; ms: number }
  | {
      ok: false;
      status: number | null;
      ms: number;
      reason: "no_token" | "github_error" | "network_error";
    };

/** TriggerResult before the timing is added (distributes over the union). */
type Outcome = TriggerResult extends infer T ? (T extends unknown ? Omit<T, "ms"> : never) : never;

export async function triggerArticlesSync(
  opts: { token?: string; fetchImpl?: typeof fetch; now?: () => number } = {},
): Promise<TriggerResult> {
  const now = opts.now ?? Date.now;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const token = (opts.token ?? process.env.GITHUB_DISPATCH_TOKEN ?? "").trim();
  const started = now();

  const result = await dispatch(token, fetchImpl);
  const done = { ...result, ms: now() - started } as TriggerResult;
  console.log(JSON.stringify({ event: "articles_sync_trigger", ...done }));
  return done;
}

async function dispatch(
  token: string,
  fetchImpl: typeof fetch,
): Promise<Outcome> {
  if (!token) return { ok: false, status: null, reason: "no_token" };
  let status: number;
  try {
    const res = await fetchImpl(DISPATCH_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "introducing-titus-articles-sync",
      },
      body: JSON.stringify({ ref: "main", inputs: { source: DISPATCH_SOURCE } }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    status = res.status;
  } catch {
    return { ok: false, status: null, reason: "network_error" };
  }
  return status === 204
    ? { ok: true, status: 204 }
    : { ok: false, status, reason: "github_error" };
}
