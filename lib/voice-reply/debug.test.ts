import { CRASH_KEY } from "@/lib/voice-reply/crash-guard";
import { debugFlags, parseFlags, resetVoiceDebugForTests, voiceLog } from "@/lib/voice-reply/debug";

const FLAGS_KEY = "titus-voice-debug";
const SID_KEY = "titus-voice-debug-sid";
const LAST_KEY = "titus-voice-debug-last";

/** Reads a Blob the page sent as text. */
function blobText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

/** Every beacon the page has sent so far through sendBeacon, parsed. */
async function beacons(): Promise<Array<{ sid: string; pid: string; seq: number; t: number; ev: string; d: Record<string, unknown> }>> {
  const sends = jest.mocked(navigator.sendBeacon).mock.calls;
  return Promise.all(sends.map(async ([, body]) => JSON.parse(await blobText(body as Blob))));
}

/** The beacons with one event name, in the order they were sent. */
async function eventsNamed(ev: string) {
  return (await beacons()).filter((b) => b.ev === ev);
}

/** Points the page at a URL with the given query, as a visitor would open it. */
function openPage(query = "") {
  window.history.replaceState({}, "", `/${query}`);
}

// Window listeners the debug module adds for a page. They are never removed by the module, so the tests remove
// them themselves, to keep one test's page from sending beacons during another.
let addedListeners: Array<[string, EventListener]> = [];
const realAddEventListener = EventTarget.prototype.addEventListener;

beforeEach(() => {
  resetVoiceDebugForTests();
  window.sessionStorage.clear();
  window.localStorage.clear();
  openPage();
  addedListeners = [];
  jest.spyOn(window, "addEventListener").mockImplementation((type: string, fn: EventListenerOrEventListenerObject | null) => {
    if (fn) addedListeners.push([type, fn as EventListener]);
    realAddEventListener.call(window, type, fn as EventListener);
  });
  Object.defineProperty(navigator, "sendBeacon", { value: jest.fn(() => true), configurable: true, writable: true });
  // The page's first beacon reads how the page was loaded; jsdom has no navigation timing, so give it one.
  Object.defineProperty(performance, "getEntriesByType", {
    value: jest.fn(() => [{ type: "navigate" }]),
    configurable: true,
    writable: true,
  });
});

afterEach(() => {
  for (const [type, fn] of addedListeners) window.removeEventListener(type, fn);
  addedListeners = [];
  jest.restoreAllMocks();
  delete (navigator as unknown as { sendBeacon?: unknown }).sendBeacon;
  delete (performance as unknown as { getEntriesByType?: unknown }).getEntriesByType;
  delete (globalThis as unknown as { fetch?: unknown }).fetch;
  resetVoiceDebugForTests();
  window.sessionStorage.clear();
  window.localStorage.clear();
  openPage();
});

describe("parseFlags", () => {
  it("is null when there is no voicedebug value, so diagnostics stay off", () => {
    expect(parseFlags(null)).toBeNull();
  });

  it("turns diagnostics on with no switches for a plain 1", () => {
    expect(parseFlags("1")).toEqual({ on: true, nohl: false, nosession: false, short: false });
  });

  it("turns diagnostics on for an empty value too (a bare ?voicedebug)", () => {
    expect(parseFlags("")).toEqual({ on: true, nohl: false, nosession: false, short: false });
  });

  it("reads comma-separated switches", () => {
    expect(parseFlags("nohl,short")).toEqual({ on: true, nohl: true, nosession: false, short: true });
  });

  it("reads switches separated by spaces, and ignores unknown words", () => {
    expect(parseFlags("nosession  bogus other")).toEqual({ on: true, nohl: false, nosession: true, short: false });
  });

  it("reads switches whatever their case", () => {
    expect(parseFlags("NoHL,SHORT")).toEqual({ on: true, nohl: true, nosession: false, short: true });
  });

  it("treats 0 and off as on too: there is no URL value that turns diagnostics off", () => {
    // Documents the current behaviour. Turning it off means clearing the tab's sessionStorage mark.
    expect(parseFlags("0")?.on).toBe(true);
    expect(parseFlags("off")?.on).toBe(true);
  });
});

describe("debugFlags", () => {
  it("is off when the URL has no voicedebug and the tab has nothing saved", () => {
    expect(debugFlags()).toEqual({ on: false, nohl: false, nosession: false, short: false });
  });

  it("reads the switches from ?voicedebug in the URL", () => {
    openPage("?voicedebug=nohl,short");
    expect(debugFlags()).toEqual({ on: true, nohl: true, nosession: false, short: true });
  });

  it("saves the URL's switches for this tab, so they survive a reload without the query", async () => {
    openPage("?voicedebug=nosession");
    debugFlags();
    expect(window.sessionStorage.getItem(FLAGS_KEY)).toBe("nosession");

    resetVoiceDebugForTests();
    openPage();
    expect(debugFlags()).toEqual({ on: true, nohl: false, nosession: true, short: false });
  });

  it("prefers the URL's switches over the ones saved in the tab", () => {
    window.sessionStorage.setItem(FLAGS_KEY, "nohl");
    openPage("?voicedebug=short");
    expect(debugFlags()).toEqual({ on: true, nohl: false, nosession: false, short: true });
  });

  it("reads the URL once per page: a later change to the address does not switch it on or off", () => {
    openPage("?voicedebug=1");
    expect(debugFlags().on).toBe(true);
    openPage();
    expect(debugFlags().on).toBe(true);
  });

  it("reads the URL again after a reset (a new page)", () => {
    openPage("?voicedebug=1");
    debugFlags();
    resetVoiceDebugForTests();
    openPage("?voicedebug=short");
    expect(debugFlags()).toEqual({ on: true, nohl: false, nosession: false, short: true });
  });

  it("sends nothing and saves nothing while off", () => {
    debugFlags();
    voiceLog("anything");
    expect(navigator.sendBeacon).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(LAST_KEY)).toBeNull();
    expect(window.sessionStorage.getItem(SID_KEY)).toBeNull();
  });
});

describe("the page beacon", () => {
  it("is the first thing sent once diagnostics are on", async () => {
    openPage("?voicedebug=1");
    debugFlags();
    const sent = await beacons();
    expect(sent[0].ev).toBe("page");
  });

  it("says how the page was loaded, what the last page and crash mark left, and the switches", async () => {
    window.sessionStorage.setItem(CRASH_KEY, "speaking");
    window.localStorage.setItem(LAST_KEY, "oldpage#9:speak-start");
    openPage("?voicedebug=nohl,short");
    debugFlags();
    const [page] = await eventsNamed("page");
    expect(page.d).toMatchObject({
      nav: "navigate",
      sidKept: false,
      mark: "speaking",
      last: "oldpage#9:speak-start",
      flags: "nohl,short",
    });
  });

  it("says flags none when no switch is on", async () => {
    openPage("?voicedebug=1");
    debugFlags();
    const [page] = await eventsNamed("page");
    expect(page.d.flags).toBe("none");
  });

  it("reports a missing navigation type as null, and a missing crash mark as null", async () => {
    jest.mocked(performance.getEntriesByType).mockImplementation(() => {
      throw new Error("no navigation timing");
    });
    openPage("?voicedebug=1");
    debugFlags();
    const [page] = await eventsNamed("page");
    expect(page.d).toMatchObject({ nav: null, mark: null, last: null, sidKept: false });
  });

  it("keeps the same tab id across pages in one tab, and marks that it was kept", async () => {
    openPage("?voicedebug=1");
    debugFlags();
    const [first] = await eventsNamed("page");
    const tab = window.sessionStorage.getItem(SID_KEY);
    expect(tab).toBe(first.sid);

    resetVoiceDebugForTests();
    jest.mocked(navigator.sendBeacon).mockClear();
    debugFlags();
    const [second] = await eventsNamed("page");
    expect(second.sid).toBe(tab);
    expect(second.d.sidKept).toBe(true);
    expect(second.pid).not.toBe(first.pid);
  });

  it("names the last beacon each page sent, so the next page can say where the last one stopped", async () => {
    openPage("?voicedebug=1");
    debugFlags();
    voiceLog("speak-start");
    voiceLog("tts-send", { i: 0 });
    const last = (await beacons()).at(-1)!;
    expect(last.ev).toBe("tts-send");
    expect(window.localStorage.getItem(LAST_KEY)).toBe(`${last.pid}#${last.seq}:${last.ev}`);
  });

  it("reports a pagehide, a pageshow and a visibility change as they happen", async () => {
    openPage("?voicedebug=1");
    debugFlags();
    window.dispatchEvent(new Event("pagehide"));
    window.dispatchEvent(new Event("pageshow"));
    // The browser fires this on document and it bubbles up to window, where the module listens.
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));

    expect((await eventsNamed("pagehide"))).toHaveLength(1);
    expect((await eventsNamed("pageshow"))).toHaveLength(1);
    expect((await eventsNamed("visibilitychange"))[0].d.state).toBe(document.visibilityState);
  });

  it("reports an uncaught error's message", async () => {
    openPage("?voicedebug=1");
    debugFlags();
    window.dispatchEvent(new ErrorEvent("error", { message: "Load failed" }));
    expect((await eventsNamed("error"))[0].d.msg).toBe("Load failed");
  });

  it("reports an unhandled rejection", async () => {
    openPage("?voicedebug=1");
    debugFlags();
    window.dispatchEvent(new Event("unhandledrejection"));
    expect(await eventsNamed("unhandledrejection")).toHaveLength(1);
  });

  it("is started once per page: a second read sends no second page beacon", async () => {
    openPage("?voicedebug=1");
    debugFlags();
    debugFlags();
    expect(await eventsNamed("page")).toHaveLength(1);
  });
});

describe("voiceLog", () => {
  beforeEach(() => openPage("?voicedebug=1"));

  it("sends one beacon to /api/voice-debug as a plain-text Blob", async () => {
    debugFlags();
    voiceLog("tts-audio", { i: 2, ms: 40 });
    const calls = jest.mocked(navigator.sendBeacon).mock.calls;
    const [, body] = calls[calls.length - 1];
    expect(calls[calls.length - 1][0]).toBe("/api/voice-debug");
    expect(body).toBeInstanceOf(Blob);
    expect((body as Blob).type).toBe("text/plain");
  });

  it("sends the tab id, page id, a sequence number, a time and the event with its data", async () => {
    debugFlags();
    voiceLog("tts-audio", { i: 2, ms: 40 });
    const last = (await beacons()).at(-1)!;
    expect(last).toMatchObject({ ev: "tts-audio", d: { i: 2, ms: 40 } });
    expect(last.sid).toBe(window.sessionStorage.getItem(SID_KEY));
    expect(last.pid).toMatch(/^[a-z0-9]{1,16}$/);
    expect(typeof last.t).toBe("number");
  });

  it("numbers each beacon in a page, one after another", async () => {
    debugFlags();
    voiceLog("a");
    voiceLog("b");
    voiceLog("c");
    const sent = await beacons();
    expect(sent.map((b) => b.seq)).toEqual([1, 2, 3, 4]); // 1 is the page beacon
  });

  it("sends an empty data bag when no data is given", async () => {
    debugFlags();
    voiceLog("halt");
    expect((await beacons()).at(-1)!.d).toEqual({});
  });

  it("falls back to fetch with keepalive when sendBeacon refuses the beacon", async () => {
    debugFlags();
    jest.mocked(navigator.sendBeacon).mockReturnValue(false);
    const fetchMock = jest.fn(() => Promise.resolve({} as Response));
    (globalThis as unknown as { fetch: unknown }).fetch = fetchMock;

    voiceLog("played", { i: 1 });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/voice-debug");
    expect(init).toMatchObject({ method: "POST", keepalive: true });
    expect(JSON.parse(String(init.body))).toMatchObject({ ev: "played", d: { i: 1 } });
  });

  it("falls back to fetch when the browser has no sendBeacon at all", () => {
    debugFlags();
    delete (navigator as unknown as { sendBeacon?: unknown }).sendBeacon;
    const fetchMock = jest.fn(() => Promise.resolve({} as Response));
    (globalThis as unknown as { fetch: unknown }).fetch = fetchMock;

    voiceLog("halt");

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("never throws when sendBeacon throws, and the page goes on", () => {
    debugFlags();
    jest.mocked(navigator.sendBeacon).mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => voiceLog("speak-start")).not.toThrow();
  });

  it("never throws when the fallback fetch rejects", async () => {
    debugFlags();
    jest.mocked(navigator.sendBeacon).mockReturnValue(false);
    (globalThis as unknown as { fetch: unknown }).fetch = jest.fn(() => Promise.reject(new Error("offline")));
    expect(() => voiceLog("done")).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  it("still sends when localStorage refuses the last-event note", async () => {
    debugFlags();
    jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    expect(() => voiceLog("done")).not.toThrow();
    expect(navigator.sendBeacon).toHaveBeenCalled();
  });
});

describe("resetVoiceDebugForTests", () => {
  it("forgets the switches, so the next read starts again from the URL", () => {
    openPage("?voicedebug=nohl");
    expect(debugFlags().nohl).toBe(true);
    resetVoiceDebugForTests();
    openPage();
    window.sessionStorage.clear();
    expect(debugFlags().on).toBe(false);
  });

  it("restarts the sequence numbers at 1 for the next page", async () => {
    openPage("?voicedebug=1");
    debugFlags();
    voiceLog("a");
    resetVoiceDebugForTests();
    jest.mocked(navigator.sendBeacon).mockClear();
    debugFlags();
    voiceLog("b");
    // The new page's beacons: its page beacon (1), then "b" (2).
    expect((await beacons()).map((b) => b.seq)).toEqual([1, 2]);
  });
});
