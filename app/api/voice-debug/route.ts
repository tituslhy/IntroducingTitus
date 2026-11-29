import { NextRequest } from "next/server";
import { checkOrigin, createRateLimiter, getClientIp } from "@/lib/api-guards";
import { parseDebugBeacon } from "@/lib/voice-reply/debug-beacon";

// ---------------------------------------------------------------------------
// TEMPORARY. Voice-reply diagnostics: POST one beacon → one log line.
//
// Only a page opened with ?voicedebug sends these (lib/voice-reply/debug.ts), to find where iPhone Safari dies
// while speaking a reply (bug-reports/2026-11-29-iphone-safari-refreshes-during-voice-reply.md). A beacon carries
// an event name, timings and counts: never the reply's text, the audio or the IP (the IP only keys the in-memory
// rate limit). Remove this route and lib/voice-reply/debug*.ts once the bug is fixed.
// ---------------------------------------------------------------------------

const MAX_BODY_BYTES = 4_000;
// A spoken reply sends a few dozen beacons; this is plenty for one person testing.
const checkRateLimit = createRateLimiter(60_000, 240);

export async function POST(request: NextRequest): Promise<Response> {
  if (!checkOrigin(request)) return new Response(null, { status: 403 });
  if (checkRateLimit(getClientIp(request)).limited) return new Response(null, { status: 429 });
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_BODY_BYTES) return new Response(null, { status: 413 });

  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) return new Response(null, { status: 413 });
  const beacon = parseDebugBeacon(raw);
  if (!beacon) return new Response(null, { status: 400 });

  console.log(`[voice-debug] ${JSON.stringify(beacon)}`);
  return new Response(null, { status: 204 });
}
