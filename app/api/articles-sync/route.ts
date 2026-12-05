import { handleSchedule } from "@vercel/schedules";
import { triggerArticlesSync } from "@/lib/articles-sync-trigger";

// ---------------------------------------------------------------------------
// The articles-sync schedule (vercel.json, 08:17 Singapore) runs this. It asks
// GitHub to start .github/workflows/articles-sync.yml; GitHub's own cron is the
// backup. Vercel's scheduler is the only intended caller: handleSchedule
// answers 400 to a request without its CloudEvent headers.
//
// A failed dispatch throws, so the run shows as failed in Vercel's Schedules
// history. The error names the reason only, never the token.
// ---------------------------------------------------------------------------

export const POST = handleSchedule(async () => {
  const result = await triggerArticlesSync();
  if (!result.ok) throw new Error(`articles sync trigger failed: ${result.reason}`);
});
