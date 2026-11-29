/**
 * TEMPORARY voice diagnostics, for the iPhone Safari reload while speaking
 * (bug-reports/2026-11-29-iphone-safari-refreshes-during-voice-reply.md). Off unless the page was opened with
 * `?voicedebug`: then each step of a spoken reply sends a beacon to /api/voice-debug, which logs it on Vercel.
 * A beacon holds an event name, timings and counts, never the reply's text or audio.
 *
 * `?voicedebug=1` only logs. Switches, comma-separated, turn one suspect off each (no new deploy needed):
 *   nohl      no amber highlight on the sentence being spoken (CSS Custom Highlight API)
 *   nosession leave iOS's audio session alone (navigator.audioSession)
 *   short     make speech in pieces of at most 60 characters instead of 160
 * e.g. `?voicedebug=nohl,short`.
 *
 * Remove this file, debug-beacon.ts and app/api/voice-debug once the bug is fixed.
 */
import { CRASH_KEY } from "./crash-guard";
import type { DebugValue } from "./debug-beacon";

export type DebugFlags = { on: boolean; nohl: boolean; nosession: boolean; short: boolean };

const OFF: DebugFlags = { on: false, nohl: false, nosession: false, short: false };
const FLAGS_KEY = "titus-voice-debug";
const SID_KEY = "titus-voice-debug-sid";
/** In localStorage: the last event a page sent, so the next page can say where the last one stopped. */
const LAST_KEY = "titus-voice-debug-last";

const randomId = () => Math.random().toString(36).slice(2, 10);

function session(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}
function local(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}
function get(store: Storage | null, key: string): string | null {
  try {
    return store?.getItem(key) ?? null;
  } catch {
    return null;
  }
}
function put(store: Storage | null, key: string, value: string): void {
  try {
    store?.setItem(key, value);
  } catch {
    // No storage: carry on.
  }
}

/** The switches in a `voicedebug` value ("1", "nohl,short"); null when there is none. */
export function parseFlags(value: string | null): DebugFlags | null {
  if (value === null) return null;
  const words = new Set(value.toLowerCase().split(/[\s,]+/).filter(Boolean));
  return { on: true, nohl: words.has("nohl"), nosession: words.has("nosession"), short: words.has("short") };
}

let flags: DebugFlags | null = null;
let pid = "";
let sid = "";
let seq = 0;

/** This page's switches: from the URL, else from earlier in this tab. Read once per page load. */
export function debugFlags(): DebugFlags {
  if (flags) return flags;
  if (typeof window === "undefined") return OFF;
  let fromUrl: DebugFlags | null = null;
  try {
    fromUrl = parseFlags(new URL(window.location.href).searchParams.get("voicedebug"));
  } catch {
    fromUrl = null;
  }
  const fromTab = parseFlags(get(session(), FLAGS_KEY));
  flags = fromUrl ?? fromTab ?? OFF;
  if (fromUrl) put(session(), FLAGS_KEY, new URL(window.location.href).searchParams.get("voicedebug") ?? "1");
  if (flags.on) start();
  return flags;
}

/** The first beacon of a page: what the last page left behind, and how this one was loaded. */
function start() {
  pid = randomId();
  const s = session();
  const oldSid = get(s, SID_KEY);
  sid = oldSid ?? randomId();
  if (!oldSid) put(s, SID_KEY, sid);
  let nav: string | null = null;
  try {
    nav = (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type ?? null;
  } catch {
    nav = null;
  }
  const g = globalThis as { CSS?: { highlights?: unknown }; Highlight?: unknown };
  voiceLog("page", {
    nav,
    sidKept: oldSid !== null,
    mark: get(s, CRASH_KEY),
    last: get(local(), LAST_KEY),
    flags: [flags?.nohl && "nohl", flags?.nosession && "nosession", flags?.short && "short"].filter(Boolean).join(",") || "none",
    webgpu: typeof navigator !== "undefined" && "gpu" in navigator,
    hlApi: !!g.CSS?.highlights && typeof g.Highlight === "function",
    audioSession: typeof navigator !== "undefined" && "audioSession" in navigator,
    ua: typeof navigator !== "undefined" ? navigator.userAgent : null,
  });
  const on = (type: string, fn: (e: Event) => Record<string, DebugValue>) =>
    window.addEventListener(type, (e) => voiceLog(type, fn(e)));
  on("pagehide", (e) => ({ persisted: (e as PageTransitionEvent).persisted }));
  on("pageshow", (e) => ({ persisted: (e as PageTransitionEvent).persisted }));
  on("beforeunload", () => ({}));
  on("visibilitychange", () => ({ state: document.visibilityState }));
  on("error", (e) => ({ msg: String((e as ErrorEvent).message ?? "") }));
  on("unhandledrejection", (e) => ({ msg: String((e as PromiseRejectionEvent).reason?.message ?? (e as PromiseRejectionEvent).reason ?? "") }));
}

/**
 * Sends one beacon, when diagnostics are on. sendBeacon hands it to the browser at once, so a beacon sent just
 * before the page dies still has a chance to arrive.
 */
export function voiceLog(ev: string, d: Record<string, DebugValue> = {}): void {
  if (!debugFlags().on) return;
  const body = JSON.stringify({ sid, pid, seq: ++seq, t: Math.round(performance.now()), ev, d });
  put(local(), LAST_KEY, `${pid}#${seq}:${ev}`);
  try {
    const sent = typeof navigator.sendBeacon === "function" && navigator.sendBeacon("/api/voice-debug", new Blob([body], { type: "text/plain" }));
    if (!sent) void fetch("/api/voice-debug", { method: "POST", body, keepalive: true }).catch(() => {});
  } catch {
    // Diagnostics never break the page.
  }
}

/** For tests: forget this page's switches and ids. */
export function resetVoiceDebugForTests(): void {
  flags = null;
  pid = "";
  sid = "";
  seq = 0;
}
