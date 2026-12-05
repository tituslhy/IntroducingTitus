import { handleSchedule } from "@vercel/schedules";
import { triggerArticlesSync } from "@/lib/articles-sync-trigger";

// ---------------------------------------------------------------------------
// The articles-sync schedule (vercel.json, 08:17 Singapore) runs this. It asks
// GitHub to start .github/workflows/articles-sync.yml; GitHub's own cron is the
// backup. Only Vercel's scheduler can call it: with the schedule/v1beta
// trigger (vercel.json), Vercel gives the route no public URL (it answers
// 404). handleSchedule's 400 for a request without the scheduler's
// CloudEvent headers checks their shape only; it is not authentication.
//
// A failed dispatch throws, so the run shows as failed in Vercel's Schedules
// history. The error names the reason only, never the token.
// ---------------------------------------------------------------------------

export const POST = handleSchedule(async () => {
  const result = await triggerArticlesSync();
  if (!result.ok) throw new Error(`articles sync trigger failed: ${result.reason}`);
});
