import { createRateLimiter, type RateLimitResult } from "@/lib/api-guards";
import type { PickFn, SearchFn } from "@/lib/copilot-tools";
import { pickSections } from "@/lib/section-pick";
import { searchMyWriting } from "@/lib/writing-search";

// ---------------------------------------------------------------------------
// What the A2A agent may spend (lib/a2a-executor.ts, app/api/a2a/route.ts).
//
// Two caps. Per key and skill, the way the other routes limit per IP (an agent
// on a server has one IP): a short window against loops, a daily one against
// slow drains. And one budget for Jev, shared by every key, because the Jev
// credit is the same one Ask Titus on the site searches with.
//
// Like every limiter in this app (lib/api-guards.ts) the counts live in one
// function instance, so the daily figures are soft. Accepted.
// ---------------------------------------------------------------------------

export type A2ASkill = "ask" | "fit_brief";

const DAY_MS = 24 * 60 * 60_000;

// Checked in this order; a call stopped by the first never spends a slot in the second.
const limiters: Record<A2ASkill, ((client: string) => RateLimitResult)[]> = {
  ask: [createRateLimiter(60_000, 10), createRateLimiter(DAY_MS, 20)],
  fit_brief: [createRateLimiter(10 * 60_000, 5), createRateLimiter(DAY_MS, 30)],
};

/** Counts this call against `client`'s limits for `skill`. `limited` calls must not reach the model. */
export function checkA2ALimit(client: string, skill: A2ASkill): RateLimitResult {
  let result: RateLimitResult = { limited: false, retryAfterSeconds: 0 };
  for (const check of limiters[skill]) {
    result = check(client);
    if (result.limited) return result;
  }
  return result;
}

/** A sliding-window allowance of `max` units per `windowMs`. */
export function createJevBudget(max: number, windowMs: number) {
  let taken: number[] = [];
  const prune = () => {
    const cutoff = Date.now() - windowMs;
    taken = taken.filter((t) => t > cutoff);
  };
  return {
    remaining(): number {
      prune();
      return Math.max(0, max - taken.length);
    },
    /** Spends one unit; false (and nothing spent) when none is left. */
    take(): boolean {
      prune();
      if (taken.length >= max) return false;
      taken.push(Date.now());
      return true;
    },
  };
}

export type JevBudget = ReturnType<typeof createJevBudget>;

/** 300 Jev calls a day across all A2A keys (one `ask` can make up to about 50 in the worst case, a handful normally). */
export const A2A_JEV_BUDGET: JevBudget = createJevBudget(300, DAY_MS);

/** `search_writing`'s search, one budget unit per call. Spent: finds nothing, and Jev is not called. */
export function budgetedSearch(budget: JevBudget, inner: SearchFn = searchMyWriting): SearchFn {
  return async (query, options) => (budget.take() ? inner(query, options) : []);
}

// A Jev client that always fails: pickSections then takes its own "Jev failed" path, which returns the
// sections in article order within the character budget and never touches the network.
const NO_JEV = { systemOne: () => Promise.reject(new Error("a2a jev budget spent")) };

/** The section picker, one budget unit per call. Spent: the article's own order instead of Jev's ranking. */
export function budgetedPick(budget: JevBudget, inner: PickFn = pickSections): PickFn {
  return (article, focus, options) =>
    budget.take()
      ? inner(article, focus, options)
      : pickSections(article, focus, { ...options, client: NO_JEV as unknown as NonNullable<typeof options>["client"] });
}
