/**
 * A safety net for the voice on phones. If the browser runs out of memory while the voice is speaking, iPhone Safari
 * kills the page and loads it again: no error, nothing the page can catch. So the page leaves a mark in this tab's
 * sessionStorage while it speaks and wipes it when it stops. A mark still there when the page starts means the last
 * one died mid-speech: the voice stays off for the rest of the visit, and replies are written out.
 *
 * sessionStorage belongs to this tab and is gone when the tab closes. Small pure functions that take the storage as
 * a parameter, so tests pass a fake; any storage that is missing or throws (a private window, blocked storage) just
 * means no safety net.
 */

/** The one key the voice keeps in sessionStorage. */
export const CRASH_KEY = "titus-voice";
/** Set while a reply is being spoken. */
const SPEAKING = "speaking";
/** Set once a page died mid-speech: the voice stays off in this tab. */
const OFF = "off";

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/**
 * Whether the voice must stay off in this tab: an earlier page died while speaking (its mark was never wiped), or
 * one already did this visit. Call once, when the page starts. A mark left mid-speech turns into "off", so it lasts
 * the visit.
 */
export function voiceOffAfterCrash(store: Store | null | undefined): boolean {
  if (!store) return false;
  let mark: string | null;
  try {
    mark = store.getItem(CRASH_KEY);
  } catch {
    return false;
  }
  if (mark === SPEAKING) {
    try {
      store.setItem(CRASH_KEY, OFF);
    } catch {
      // Couldn't keep it as "off": the crash is still seen, so the voice stays off for this page.
    }
  }
  return mark === SPEAKING || mark === OFF;
}

/** The voice has started speaking: leave the mark. Never overwrites "off". */
export function markSpeaking(store: Store | null | undefined): void {
  if (!store) return;
  try {
    if (store.getItem(CRASH_KEY) !== OFF) store.setItem(CRASH_KEY, SPEAKING);
  } catch {
    // No storage: no safety net.
  }
}

/** The voice stopped (finished, stopped, failed, or the page is closing normally): wipe the mark. Keeps "off". */
export function clearSpeaking(store: Store | null | undefined): void {
  if (!store) return;
  try {
    if (store.getItem(CRASH_KEY) === SPEAKING) store.removeItem(CRASH_KEY);
  } catch {
    // No storage: nothing to wipe.
  }
}

/** This tab's sessionStorage, or null where reading it throws (blocked storage) or there is none (the server). */
export function tabStorage(): Store | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}
