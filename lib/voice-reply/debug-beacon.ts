/**
 * TEMPORARY (with app/api/voice-debug and lib/voice-reply/debug.ts). The shape of one voice-diagnostics beacon,
 * checked on the server before it is logged: an event name, ids for the tab and the page load, a sequence number,
 * a time, and a flat bag of small values. Anything else, or anything too big, is refused.
 */

export type DebugValue = number | boolean | string | null;

export interface DebugBeacon {
  /** This tab's id (kept in sessionStorage: a new one after a reload means sessionStorage didn't survive). */
  sid: string;
  /** This page load's id. */
  pid: string;
  /** Beacon number within the page load. */
  seq: number;
  /** Milliseconds since the page started. */
  t: number;
  /** What happened, e.g. "tts-audio". */
  ev: string;
  d: Record<string, DebugValue>;
}

const ID = /^[a-z0-9]{1,16}$/;
const EVENT = /^[a-z0-9-]{1,40}$/;
const KEY = /^[A-Za-z0-9_]{1,24}$/;
const MAX_KEYS = 24;
const MAX_STRING = 240;

/** The beacon in `raw` (JSON), cleaned, or null when it isn't one. Strings are cut to MAX_STRING characters. */
export function parseDebugBeacon(raw: string): DebugBeacon | null {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const { sid, pid, seq, t, ev, d } = v as Record<string, unknown>;
  if (typeof sid !== "string" || !ID.test(sid) || typeof pid !== "string" || !ID.test(pid)) return null;
  if (typeof ev !== "string" || !EVENT.test(ev)) return null;
  if (!Number.isFinite(seq) || !Number.isFinite(t)) return null;
  const data: Record<string, DebugValue> = {};
  if (d !== undefined) {
    if (!d || typeof d !== "object" || Array.isArray(d)) return null;
    const entries = Object.entries(d as Record<string, unknown>);
    if (entries.length > MAX_KEYS) return null;
    for (const [k, val] of entries) {
      if (!KEY.test(k)) return null;
      if (val === null || typeof val === "boolean") data[k] = val;
      else if (typeof val === "number") data[k] = Number.isFinite(val) ? val : String(val);
      else if (typeof val === "string") data[k] = val.slice(0, MAX_STRING);
      else return null;
    }
  }
  return { sid, pid, seq: Math.round(seq as number), t: Math.round(t as number), ev, d: data };
}
