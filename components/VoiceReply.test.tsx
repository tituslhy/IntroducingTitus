import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import {
  DownloadOffer,
  HearAgainButton,
  LATE_MS,
  LaptopVoiceNote,
  SpeakingStrip,
  SpokenTag,
  ThinkingVoiceLine,
  VoiceFallbackLine,
  isAppleTouchDevice,
  isHandheld,
  useHandheld,
  useVoiceReply,
} from "./VoiceReply";
import { clearHighlight, highlightSentence } from "@/lib/voice-reply/highlight";
import type { ReplyPlayerOptions } from "@/lib/voice-reply/player";
import { KOKORO_MODEL } from "@/lib/voice-reply/config";
import { canSpeak } from "@/lib/voice-reply/support";

// ---- Fakes for the engine, the player and the browser checks (Tasks 3–5 are tested on their own) ----

interface Spoken {
  id: number;
  text: string;
  resolve(value: { audio: Float32Array; sampleRate: number }): void;
  reject(reason: Error): void;
}

class FakeEngine {
  state: "idle" | "loading" | "ready" | "failed" = "idle";
  listeners = new Set<(fraction: number) => void>();
  spoken: Spoken[] = [];
  /** The order the hook called onProgress and load in, to check it listens before it loads. */
  calls: string[] = [];
  private settle: { resolve(): void; reject(e: Error): void } | null = null;
  private promise: Promise<void> | null = null;
  private lastId = 0;

  load = jest.fn(() => {
    this.calls.push("load");
    if (!this.promise) {
      this.state = "loading";
      this.promise = new Promise<void>((resolve, reject) => (this.settle = { resolve, reject }));
    }
    return this.promise;
  });
  onProgress = jest.fn((cb: (fraction: number) => void) => {
    this.calls.push("onProgress");
    this.listeners.add(cb);
    return () => void this.listeners.delete(cb);
  });
  speak = jest.fn((text: string) => {
    const id = ++this.lastId;
    let entry!: Spoken;
    const audio = new Promise<{ audio: Float32Array; sampleRate: number }>((resolve, reject) => {
      entry = { id, text, resolve, reject };
    });
    this.spoken.push(entry);
    return { id, audio };
  });
  cancelAll = jest.fn();

  progress(fraction: number) {
    this.listeners.forEach((cb) => cb(fraction));
  }
  becomeReady() {
    this.state = "ready";
    this.settle?.resolve();
  }
  failToLoad() {
    this.state = "failed";
    this.settle?.reject(new Error("The voice failed to load."));
  }
  texts() {
    return this.spoken.map((s) => s.text);
  }
}

class FakePlayer {
  expected: number[] = [];
  played: number[] = [];
  finished = false;
  stopped = false;
  constructor(public opts: ReplyPlayerOptions) {}
  expect = (i: number) => void this.expected.push(i);
  play = (i: number) => void this.played.push(i);
  finish = () => void (this.finished = true);
  stop = () => void (this.stopped = true);
}

let mockEngine: FakeEngine;
let mockPlayers: FakePlayer[];
let mockSupport: { speak: boolean; cached: boolean };
/** When set, the browser check (canSpeak) waits for it: a test holds the check pending, then opens the gate. */
let mockEnvGate: Promise<void> | null = null;

jest.mock("@/lib/voice-reply/engine", () => ({ getVoiceEngine: () => mockEngine }));
jest.mock("@/lib/voice-reply/player", () => ({
  createReplyPlayer: (_ctx: unknown, opts: ReplyPlayerOptions) => {
    const player = new FakePlayer(opts);
    mockPlayers.push(player);
    return player;
  },
}));
jest.mock("@/lib/voice-reply/support", () => ({
  ...jest.requireActual("@/lib/voice-reply/support"),
  canSpeak: jest.fn(async () => {
    await mockEnvGate;
    return mockSupport.speak;
  }),
  isVoiceCached: async () => mockSupport.cached,
}));
jest.mock("@/lib/voice-reply/highlight", () => ({ highlightSentence: jest.fn(), clearHighlight: jest.fn() }));

class FakeAudioContext {
  static made = 0;
  static last: FakeAudioContext | null = null;
  // "interrupted": what iOS Safari marks a live context when the mic starts capturing.
  state: "suspended" | "running" | "interrupted" | "closed" = "suspended";
  currentTime = 0;
  destination = {};
  constructor() {
    FakeAudioContext.made += 1;
    FakeAudioContext.last = this;
  }
  resume = jest.fn(async () => {
    this.state = "running";
  });
}

function setPointer(coarse: boolean) {
  window.matchMedia = jest.fn((query: string) => ({
    matches: coarse && query === "(pointer: coarse)",
    media: query,
    onchange: null,
    addListener: jest.fn(),
    removeListener: jest.fn(),
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    dispatchEvent: jest.fn(() => true),
  })) as unknown as typeof window.matchMedia;
}

/** A desktop on mobile data (or Save-Data): the browser reports the connection, the pointer stays fine. */
function setConnection(connection: { type?: string; saveData?: boolean } | undefined) {
  Object.defineProperty(navigator, "connection", { value: connection, configurable: true });
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });
}

const KEY = "reply-1";
const player = () => mockPlayers[mockPlayers.length - 1];
const lastPhase = (r: { current: ReturnType<typeof useVoiceReply> }) => r.current.status?.phase ?? null;

describe("useVoiceReply", () => {
  let originalMatchMedia: typeof window.matchMedia;
  let now: jest.SpyInstance<number, []>;
  let clock = 1_000_000;

  beforeEach(() => {
    mockEngine = new FakeEngine();
    mockPlayers = [];
    mockSupport = { speak: true, cached: false };
    mockEnvGate = null;
    originalMatchMedia = window.matchMedia;
    setPointer(false);
    FakeAudioContext.made = 0;
    FakeAudioContext.last = null;
    // A browser with WebGPU, unless a test says otherwise (the hook's tap-time check).
    Object.defineProperty(navigator, "gpu", { value: { requestAdapter: async () => ({}) }, configurable: true });
    (window as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
    clock = 1_000_000;
    now = jest.spyOn(Date, "now").mockImplementation(() => clock);
    jest.mocked(highlightSentence).mockClear();
    jest.mocked(clearHighlight).mockClear();
  });
  afterEach(() => {
    window.matchMedia = originalMatchMedia;
    delete (window as unknown as { AudioContext?: unknown }).AudioContext;
    delete (navigator as unknown as { audioSession?: unknown }).audioSession;
    delete (navigator as unknown as { gpu?: unknown }).gpu;
    delete (navigator as unknown as { connection?: unknown }).connection;
    now.mockRestore();
  });

  /** A hook whose voice is already loaded (a returning visitor, or a second question). */
  async function readyHook() {
    mockSupport.cached = true;
    const hook = renderHook(() => useVoiceReply());
    act(() => hook.result.current.prime());
    await flush();
    act(() => mockEngine.becomeReady());
    await flush();
    return hook;
  }

  describe("prime", () => {
    it("sets the audio session to playback, then makes and resumes one AudioContext", () => {
      const session = { type: "auto" };
      Object.defineProperty(navigator, "audioSession", { value: session, configurable: true });
      const { result } = renderHook(() => useVoiceReply());

      act(() => result.current.prime());
      act(() => result.current.prime());

      expect(session.type).toBe("playback");
      expect(FakeAudioContext.made).toBe(1);
    });

    it("at the mic tap, makes no AudioContext and leaves the audio session on “auto”", () => {
      const session = { type: "auto" };
      Object.defineProperty(navigator, "audioSession", { value: session, configurable: true });
      const { result } = renderHook(() => useVoiceReply());

      act(() => result.current.prime({ recording: true }));

      expect(session.type).toBe("auto");
      expect(FakeAudioContext.made).toBe(0);
    });

    it("at the next mic tap, after a reply was spoken, hands the audio session back to “auto” for the mic", () => {
      const session = { type: "auto" };
      Object.defineProperty(navigator, "audioSession", { value: session, configurable: true });
      const { result } = renderHook(() => useVoiceReply());
      act(() => result.current.prime());
      expect(session.type).toBe("playback");

      act(() => result.current.prime({ recording: true }));

      expect(session.type).toBe("auto");
    });

    it("at Send, resumes a context iOS marked “interrupted” while the mic recorded", () => {
      const { result } = renderHook(() => useVoiceReply());
      act(() => result.current.prime());
      const ctx = FakeAudioContext.last!;
      expect(ctx.state).toBe("running");
      ctx.resume.mockClear();

      // The mic took the audio: iOS interrupts the live context rather than suspending it.
      ctx.state = "interrupted";
      act(() => result.current.prime());

      expect(FakeAudioContext.made).toBe(1);
      expect(ctx.resume).toHaveBeenCalledTimes(1);
    });

    describe("where the reply can't be spoken, leaves the audio session and the AudioContext alone", () => {
      let session: { type: string };
      beforeEach(() => {
        session = { type: "auto" };
        Object.defineProperty(navigator, "audioSession", { value: session, configurable: true });
      });

      it("no WebGPU", async () => {
        delete (navigator as unknown as { gpu?: unknown }).gpu;
        mockSupport.speak = false;
        const { result } = renderHook(() => useVoiceReply());

        act(() => result.current.prime());
        await flush();
        act(() => result.current.prime());

        expect(session.type).toBe("auto");
        expect(FakeAudioContext.made).toBe(0);
      });

      it("WebGPU with no adapter, once the browser has been checked", async () => {
        mockSupport.speak = false;
        const { result } = renderHook(() => useVoiceReply());
        act(() => result.current.prime({ recording: true }));
        await flush();

        act(() => result.current.prime());

        expect(session.type).toBe("auto");
        expect(FakeAudioContext.made).toBe(0);
      });

      it("after “Text is fine”", async () => {
        setPointer(true);
        const { result } = renderHook(() => useVoiceReply());
        act(() => result.current.prime({ recording: true }));
        await flush();
        act(() => result.current.answerOffer(false));

        act(() => result.current.prime());

        expect(session.type).toBe("auto");
        expect(FakeAudioContext.made).toBe(0);
      });

      it("after the voice failed to load", async () => {
        const { result } = renderHook(() => useVoiceReply());
        act(() => result.current.prime({ recording: true }));
        await flush();
        await act(async () => mockEngine.failToLoad());
        await flush();

        act(() => result.current.prime());

        expect(session.type).toBe("auto");
        expect(FakeAudioContext.made).toBe(0);
      });
    });

    it("on a computer without the voice yet, starts the download, listening for progress first", async () => {
      const { result } = renderHook(() => useVoiceReply());
      act(() => result.current.prime({ recording: true }));
      await flush();

      expect(mockEngine.load).toHaveBeenCalledTimes(1);
      expect(mockEngine.calls.slice(0, 2)).toEqual(["onProgress", "load"]);
      expect(result.current.status).toBeNull();
    });

    it("on a desktop on mobile data without the voice yet, offers the download instead and downloads nothing", async () => {
      setConnection({ type: "cellular" });
      const { result } = renderHook(() => useVoiceReply());
      act(() => result.current.prime({ recording: true }));
      await flush();

      expect(lastPhase(result)).toBe("offer");
      expect(mockEngine.load).not.toHaveBeenCalled();
    });

    it("on a desktop with Save-Data on, offers the download too", async () => {
      setConnection({ type: "wifi", saveData: true });
      const { result } = renderHook(() => useVoiceReply());
      act(() => result.current.prime({ recording: true }));
      await flush();

      expect(lastPhase(result)).toBe("offer");
      expect(mockEngine.load).not.toHaveBeenCalled();
    });

    it("on a desktop on mobile data that already has the voice, makes no offer and loads it", async () => {
      setConnection({ type: "cellular" });
      mockSupport.cached = true;
      const { result } = renderHook(() => useVoiceReply());
      act(() => result.current.prime({ recording: true }));
      await flush();

      expect(result.current.status).toBeNull();
      expect(mockEngine.load).toHaveBeenCalledTimes(1);
    });

    it("without WebGPU, downloads nothing and says it is not supported", async () => {
      mockSupport.speak = false;
      const { result } = renderHook(() => useVoiceReply());
      act(() => result.current.prime({ recording: true }));
      await flush();

      expect(mockEngine.load).not.toHaveBeenCalled();
      expect(result.current.supported).toBe(false);
    });
  });

  describe("the offer on mobile data", () => {
    async function offerOnMobileData() {
      setConnection({ type: "cellular" });
      const hook = renderHook(() => useVoiceReply());
      act(() => hook.result.current.prime({ recording: true }));
      await flush();
      return hook;
    }

    it("“Speak replies” starts the download, and the waiting question then waits for the voice", async () => {
      const { result } = await offerOnMobileData();
      act(() => result.current.begin(KEY));
      await flush();
      expect(lastPhase(result)).toBe("offer");
      expect(result.current.status?.key).toBe(KEY);

      act(() => result.current.answerOffer(true));
      await flush();

      expect(mockEngine.load).toHaveBeenCalledTimes(1);
      expect(result.current.status).toMatchObject({ key: KEY, phase: "loading", firstTime: true });
    });

    it("“Text is fine” speaks nothing for this reply, and does not ask again for the next spoken question", async () => {
      const { result } = await offerOnMobileData();
      act(() => result.current.begin(KEY));
      await flush();
      act(() => result.current.answerOffer(false));
      await flush();
      expect(result.current.status).toBeNull();

      act(() => {
        result.current.feed("Hello there. More");
        result.current.finish("Hello there. More.");
      });
      act(() => result.current.prime({ recording: true }));
      act(() => result.current.begin("reply-2"));
      await flush();

      expect(result.current.status).toBeNull();
      expect(mockEngine.load).not.toHaveBeenCalled();
      expect(mockEngine.speak).not.toHaveBeenCalled();
    });
  });

  describe("the first time: waiting for the download", () => {
    async function downloading() {
      const hook = renderHook(() => useVoiceReply());
      act(() => hook.result.current.prime({ recording: true }));
      await flush();
      act(() => hook.result.current.begin(KEY));
      await flush();
      return hook;
    }

    it("reports the real percentage and megabytes, never going backwards", async () => {
      const { result } = await downloading();
      act(() => mockEngine.progress(0.38));
      expect(result.current.status).toMatchObject({ phase: "loading", firstTime: true, progress: 38, loadedMb: 65 });

      act(() => mockEngine.progress(0.2));
      expect(result.current.status).toMatchObject({ progress: 38, loadedMb: 65 });
    });

    it("a cached voice is no first time", async () => {
      mockSupport.cached = true;
      const { result } = await downloading();
      expect(result.current.status).toMatchObject({ phase: "loading", firstTime: false });
    });

    it("ready while the reply streams: starts speaking what has arrived", async () => {
      const { result } = await downloading();
      act(() => result.current.feed("I started in supply chain. Then"));
      expect(mockEngine.speak).not.toHaveBeenCalled();

      act(() => mockEngine.becomeReady());
      await flush();

      expect(lastPhase(result)).toBe("speaking");
      expect(mockEngine.texts()).toEqual(["I started in supply chain."]);
    });

    it("ready within 8 s of the reply finishing, with no interaction: speech starts by itself", async () => {
      const { result } = await downloading();
      act(() => result.current.finish("One sentence. Two sentences."));
      clock += LATE_MS - 500;
      act(() => mockEngine.becomeReady());
      await flush();

      expect(lastPhase(result)).toBe("speaking");
      expect(mockEngine.texts()).toEqual(["One sentence.", "Two sentences."]);
      expect(player().finished).toBe(true);
    });

    it("ready more than 8 s after the reply finished: the late strip, and nothing said", async () => {
      const { result } = await downloading();
      act(() => result.current.finish("One sentence. Two sentences."));
      clock += LATE_MS + 1;
      act(() => mockEngine.becomeReady());
      await flush();

      expect(lastPhase(result)).toBe("late");
      expect(mockEngine.speak).not.toHaveBeenCalled();
    });

    it("ready in time, but the visitor typed, tapped the mic or scrolled since: the late strip", async () => {
      const { result } = await downloading();
      act(() => result.current.finish("One sentence."));
      act(() => result.current.noteInteraction());
      act(() => mockEngine.becomeReady());
      await flush();

      expect(lastPhase(result)).toBe("late");
      expect(mockEngine.speak).not.toHaveBeenCalled();
    });

    it("“Hear this reply” on the late strip plays it from sentence 0", async () => {
      const { result } = await downloading();
      act(() => result.current.finish("One sentence. Two sentences."));
      clock += LATE_MS + 1;
      act(() => mockEngine.becomeReady());
      await flush();

      act(() => result.current.hearAgain(KEY));

      expect(lastPhase(result)).toBe("speaking");
      expect(mockEngine.texts()).toEqual(["One sentence.", "Two sentences."]);
      expect(player().expected).toEqual([0, 1]);
    });

    it("the late strip stays when the visitor types (stop); its ✕ (justRead) dismisses it", async () => {
      const { result } = await downloading();
      act(() => result.current.finish("One sentence."));
      act(() => result.current.noteInteraction());
      act(() => mockEngine.becomeReady());
      await flush();

      act(() => result.current.stop());
      expect(lastPhase(result)).toBe("late");
      act(() => result.current.justRead());
      expect(result.current.status).toBeNull();
    });

    it("stopped mid-stream, the voice arriving before the reply is in: “Hear this reply” reads what has arrived", async () => {
      const { result } = await downloading();
      act(() => result.current.feed("One sentence. Two"));
      act(() => result.current.stop());
      act(() => mockEngine.becomeReady());
      await flush();
      expect(lastPhase(result)).toBe("late");

      act(() => result.current.hearAgain(KEY));
      expect(lastPhase(result)).toBe("speaking");
      expect(mockEngine.texts()).toEqual(["One sentence."]);
      act(() => result.current.finish("One sentence. Two sentences."));
      expect(mockEngine.texts()).toEqual(["One sentence.", "Two sentences."]);
      expect(player().finished).toBe(true);
    });

    it("“Just read”: nothing is spoken for this reply when the voice arrives", async () => {
      const { result } = await downloading();
      act(() => result.current.finish("One sentence."));
      act(() => result.current.justRead());
      expect(result.current.status).toBeNull();

      act(() => mockEngine.becomeReady());
      await flush();

      expect(mockEngine.speak).not.toHaveBeenCalled();
      expect(result.current.status).toBeNull();
    });

    it("stopped (the drawer closed) while the download is pending: nothing is spoken when it resolves", async () => {
      const { result } = await downloading();
      act(() => result.current.feed("One sentence. Two"));
      act(() => result.current.stop());
      act(() => mockEngine.becomeReady());
      await flush();
      act(() => result.current.finish("One sentence. Two."));
      await flush();

      expect(mockEngine.speak).not.toHaveBeenCalled();
    });

    it("the download failing: the fallback line", async () => {
      const { result } = await downloading();
      act(() => mockEngine.failToLoad());
      await flush();

      expect(lastPhase(result)).toBe("failed");
    });
  });

  describe("speaking a streaming reply", () => {
    it("sends each sentence to the engine once it is complete, and the last fragment on finish", async () => {
      const { result } = await readyHook();
      act(() => result.current.begin(KEY));
      await flush();
      expect(lastPhase(result)).toBe("speaking");

      act(() => result.current.feed("I started at Toyota. Then I"));
      expect(mockEngine.texts()).toEqual(["I started at Toyota."]);
      act(() => result.current.feed("I started at Toyota. Then I moved into data science. Now"));
      expect(mockEngine.texts()).toEqual(["I started at Toyota.", "Then I moved into data science."]);
      act(() => result.current.finish("I started at Toyota. Then I moved into data science. Now I lead AI"));

      expect(mockEngine.texts()).toEqual(["I started at Toyota.", "Then I moved into data science.", "Now I lead AI"]);
      expect(player().expected).toEqual([0, 1, 2]);
      expect(player().finished).toBe(true);
    });

    it("holds a sentence ending in a full stop until more text arrives, so “etc.” can grow", async () => {
      const { result } = await readyHook();
      act(() => result.current.begin(KEY));
      await flush();

      act(() => result.current.feed("I used LangChain, DSPy etc."));
      expect(mockEngine.speak).not.toHaveBeenCalled();
      act(() => result.current.feed("I used LangChain, DSPy etc. and more"));
      expect(mockEngine.speak).not.toHaveBeenCalled();
      act(() => result.current.finish("I used LangChain, DSPy etc. and more."));

      expect(mockEngine.texts()).toEqual(["I used LangChain, DSPy etc. and more."]);
    });

    it("never sends the same sentence twice", async () => {
      const { result } = await readyHook();
      act(() => result.current.begin(KEY));
      await flush();

      act(() => result.current.feed("One here. Two"));
      act(() => result.current.feed("One here. Two"));
      act(() => result.current.feed("One here. Two there. Three"));
      act(() => result.current.finish("One here. Two there. Three."));

      expect(mockEngine.texts()).toEqual(["One here.", "Two there.", "Three."]);
    });

    it("hands each sentence's audio to the player, and highlights it in the reply as it plays", async () => {
      document.body.innerHTML = `<article id="copilot-msg-${KEY}">One here.</article>`;
      const { result } = await readyHook();
      act(() => result.current.begin(KEY));
      await flush();
      act(() => result.current.finish("One here."));

      await act(async () => mockEngine.spoken[0].resolve({ audio: new Float32Array(4), sampleRate: 24000 }));
      expect(player().played).toEqual([0]);

      act(() => player().opts.onSentence(0));
      expect(highlightSentence).toHaveBeenCalledWith(document.getElementById(`copilot-msg-${KEY}`), "One here.");
      document.body.innerHTML = "";
    });

    it("done: stops the player, clears the highlight and offers “hear again”", async () => {
      const { result } = await readyHook();
      act(() => result.current.begin(KEY));
      await flush();
      act(() => result.current.finish("One here."));

      act(() => player().opts.onDone());

      expect(player().stopped).toBe(true);
      expect(clearHighlight).toHaveBeenCalled();
      expect(result.current.status).toMatchObject({ key: KEY, phase: "done" });
    });

    it("“hear again” replays from sentence 0, with the audio it kept", async () => {
      const { result } = await readyHook();
      act(() => result.current.begin(KEY));
      await flush();
      act(() => result.current.finish("One here. Two there."));
      await act(async () => {
        mockEngine.spoken[0].resolve({ audio: new Float32Array(4), sampleRate: 24000 });
        mockEngine.spoken[1].resolve({ audio: new Float32Array(4), sampleRate: 24000 });
      });
      act(() => player().opts.onDone());
      const first = player();

      act(() => result.current.hearAgain(KEY));

      expect(player()).not.toBe(first);
      expect(player().expected).toEqual([0, 1]);
      expect(player().played).toEqual([0, 1]);
      expect(mockEngine.speak).toHaveBeenCalledTimes(2);
      expect(lastPhase(result)).toBe("speaking");
    });

    it("“hear again” only works for the reply it belongs to", async () => {
      const { result } = await readyHook();
      act(() => result.current.begin(KEY));
      await flush();
      act(() => result.current.finish("One here."));
      act(() => player().opts.onDone());

      act(() => result.current.hearAgain("another-reply"));
      expect(mockPlayers).toHaveLength(1);
    });

    it("stop: silences the player, drops the engine's queue, and the reply can be heard again", async () => {
      const { result } = await readyHook();
      act(() => result.current.begin(KEY));
      await flush();
      act(() => result.current.finish("One here. Two there."));

      act(() => result.current.stop());

      expect(player().stopped).toBe(true);
      expect(mockEngine.cancelAll).toHaveBeenCalled();
      expect(clearHighlight).toHaveBeenCalled();
      expect(result.current.status).toMatchObject({ key: KEY, phase: "done" });
    });

    it("stop mid-stream: nothing more is sent, and “hear again” comes once the reply is in", async () => {
      const { result } = await readyHook();
      act(() => result.current.begin(KEY));
      await flush();
      act(() => result.current.feed("One here. Two"));
      act(() => result.current.stop());
      expect(result.current.status).toBeNull();

      act(() => result.current.feed("One here. Two there. Three"));
      act(() => result.current.finish("One here. Two there. Three."));

      expect(mockEngine.texts()).toEqual(["One here."]);
      expect(lastPhase(result)).toBe("done");
    });

    it("a stall: stops the player and shows the fallback line", async () => {
      const { result } = await readyHook();
      act(() => result.current.begin(KEY));
      await flush();
      act(() => result.current.feed("One here. Two"));

      act(() => player().opts.onStall());

      expect(player().stopped).toBe(true);
      expect(result.current.status).toMatchObject({ key: KEY, phase: "failed" });
      act(() => result.current.finish("One here. Two there."));
      expect(mockEngine.texts()).toEqual(["One here."]);
    });

    it("a sentence the engine fails to make: the fallback line", async () => {
      const { result } = await readyHook();
      act(() => result.current.begin(KEY));
      await flush();
      act(() => result.current.finish("One here."));

      await act(async () => mockEngine.spoken[0].reject(new Error("worker error")));

      expect(lastPhase(result)).toBe("failed");
    });

    it("without WebGPU, a spoken question gets the fallback line", async () => {
      mockSupport.speak = false;
      const { result } = renderHook(() => useVoiceReply());
      act(() => result.current.begin(KEY));
      await flush();

      expect(lastPhase(result)).toBe("failed");
      act(() => result.current.finish("One here."));
      expect(mockEngine.speak).not.toHaveBeenCalled();
    });

    it("once the browser is known, the next question decides at once (no flash of the out-loud line)", async () => {
      mockSupport.speak = false;
      const { result } = renderHook(() => useVoiceReply());
      act(() => result.current.prime({ recording: true }));
      await flush();

      act(() => result.current.begin(KEY));

      expect(lastPhase(result)).toBe("failed");
    });

    it("a new question drops the engine's queue even when the voice was loaded before this drawer (a remount)", async () => {
      mockEngine.state = "ready";
      const { result } = renderHook(() => useVoiceReply());
      act(() => result.current.begin(KEY));
      await flush();
      act(() => result.current.feed("One here. Two"));
      mockEngine.cancelAll.mockClear();

      act(() => result.current.begin("reply-2"));

      expect(mockEngine.cancelAll).toHaveBeenCalled();
    });

    describe("the voice already loaded, the browser check still pending", () => {
      /** Holds the browser check open; call the returned function to let it answer. */
      function holdBrowserCheck() {
        let open!: () => void;
        mockEnvGate = new Promise<void>((resolve) => (open = resolve));
        return open;
      }

      it("stopped (the drawer closed) meanwhile: when the check resolves, nothing is spoken and the late strip shows", async () => {
        mockEngine.state = "ready";
        const openCheck = holdBrowserCheck();
        const { result } = renderHook(() => useVoiceReply());
        act(() => result.current.begin(KEY));
        await flush();
        act(() => result.current.stop());

        openCheck();
        await flush();

        expect(lastPhase(result)).toBe("late");
        expect(mockEngine.speak).not.toHaveBeenCalled();
        expect(mockPlayers).toHaveLength(0);
      });

      it("not stopped: when the check resolves, the reply starts speaking straight away", async () => {
        mockEngine.state = "ready";
        const openCheck = holdBrowserCheck();
        const { result } = renderHook(() => useVoiceReply());
        act(() => result.current.begin(KEY));
        await flush();
        act(() => result.current.feed("One here. Two"));

        openCheck();
        await flush();

        expect(lastPhase(result)).toBe("speaking");
        expect(mockEngine.texts()).toEqual(["One here."]);
      });
    });

    it("a second spoken question during speech stops the first; the first's late audio never plays", async () => {
      const { result } = await readyHook();
      act(() => result.current.begin(KEY));
      await flush();
      act(() => result.current.feed("First reply here. More"));
      const first = player();

      act(() => result.current.begin("reply-2"));
      await flush();
      expect(first.stopped).toBe(true);
      expect(mockEngine.cancelAll).toHaveBeenCalled();
      act(() => result.current.feed("Second reply. More"));
      const second = player();

      // The first question's sentence comes back after all (a worker finishing what it had started).
      await act(async () => mockEngine.spoken[0].resolve({ audio: new Float32Array(4), sampleRate: 24000 }));

      expect(first.played).toEqual([]);
      expect(second.played).toEqual([]);
      expect(second.expected).toEqual([0]);
      expect(result.current.status?.key).toBe("reply-2");
    });
  });

  describe("on an iPhone or iPad", () => {
    let session: { type: string };
    beforeEach(() => {
      fakeNavigator(IPHONE_UA, 5);
      session = { type: "auto" };
      Object.defineProperty(navigator, "audioSession", { value: session, configurable: true });
      jest.mocked(canSpeak).mockClear();
    });
    afterEach(restoreNavigator);

    it("the browser check never asks WebGPU for an adapter, even where WebGPU is there", async () => {
      const requestAdapter = jest.fn(async () => ({}));
      Object.defineProperty(navigator, "gpu", { value: { requestAdapter }, configurable: true });
      const { result } = renderHook(() => useVoiceReply());

      act(() => result.current.prime({ recording: true }));
      await flush();

      expect(canSpeak).not.toHaveBeenCalled();
      expect(requestAdapter).not.toHaveBeenCalled();
    });

    it("at the mic tap: no download, no offer, no model load and no AudioContext", async () => {
      const { result } = renderHook(() => useVoiceReply());

      act(() => result.current.prime({ recording: true }));
      await flush();

      expect(mockEngine.load).not.toHaveBeenCalled();
      expect(mockEngine.onProgress).not.toHaveBeenCalled();
      expect(result.current.status).toBeNull();
      expect(FakeAudioContext.made).toBe(0);
      expect(session.type).toBe("auto");
    });

    it("at Send, once the browser has been checked: no AudioContext, and the audio session is left alone", async () => {
      const { result } = renderHook(() => useVoiceReply());
      act(() => result.current.prime({ recording: true }));
      await flush();

      act(() => result.current.prime());

      expect(FakeAudioContext.made).toBe(0);
      expect(session.type).toBe("auto");
      expect(mockEngine.load).not.toHaveBeenCalled();
    });

    // Suspected source bug: at Send the browser check has not answered yet, so `canPlay` falls back to
    // `hasGpu()`. On an iPhone with WebGPU that is true, and the audio gets primed anyway.
    it("at Send, before the browser has been checked (first tap of the visit): no AudioContext, session untouched", async () => {
      const { result } = renderHook(() => useVoiceReply());

      act(() => result.current.prime());
      await flush();

      expect(FakeAudioContext.made).toBe(0);
      expect(session.type).toBe("auto");
    });

    it("a spoken question: fails at once, with no download, no speech and no AudioContext", async () => {
      const { result } = renderHook(() => useVoiceReply());
      act(() => result.current.prime({ recording: true }));
      await flush();

      act(() => result.current.begin(KEY));
      await flush();
      act(() => result.current.feed("One sentence here. And a second."));
      act(() => result.current.finish("One sentence here. And a second."));
      await flush();

      expect(lastPhase(result)).toBe("failed");
      expect(result.current.supported).toBe(false);
      expect(mockEngine.load).not.toHaveBeenCalled();
      expect(mockEngine.speak).not.toHaveBeenCalled();
      expect(mockPlayers).toHaveLength(0);
      expect(FakeAudioContext.made).toBe(0);
    });

    it("a spoken question before any tap: checks the browser, then fails without a download", async () => {
      const { result } = renderHook(() => useVoiceReply());

      act(() => result.current.begin(KEY));
      await flush();

      expect(canSpeak).not.toHaveBeenCalled();
      expect(lastPhase(result)).toBe("failed");
      expect(result.current.supported).toBe(false);
      expect(mockEngine.load).not.toHaveBeenCalled();
    });

    it("a phone with the voice already cached: still never loads it, and no offer", async () => {
      mockSupport.cached = true;
      const { result } = renderHook(() => useVoiceReply());

      act(() => result.current.prime({ recording: true }));
      await flush();
      act(() => result.current.prime());
      await flush();

      expect(mockEngine.load).not.toHaveBeenCalled();
      expect(result.current.status).toBeNull();
      expect(FakeAudioContext.made).toBe(0);
    });

    it("“Speak replies” on the offer is never shown, so answering it cannot start a download", async () => {
      setPointer(true);
      const { result } = renderHook(() => useVoiceReply());
      act(() => result.current.prime({ recording: true }));
      await flush();

      expect(result.current.status).toBeNull();
      expect(mockEngine.load).not.toHaveBeenCalled();
    });

    it("deviceCanSpeak is off even where WebGPU is there, so the privacy line keeps “nothing stored”, while supported is off", async () => {
      const { result } = renderHook(() => useVoiceReply());
      expect(result.current.deviceCanSpeak).toBe(false);

      act(() => result.current.prime({ recording: true }));
      await flush();

      expect(result.current.deviceCanSpeak).toBe(false);
      expect(result.current.supported).toBe(false);
    });

    it("without WebGPU, deviceCanSpeak is false as on any device", () => {
      delete (navigator as unknown as { gpu?: unknown }).gpu;
      const { result } = renderHook(() => useVoiceReply());

      expect(result.current.deviceCanSpeak).toBe(false);
    });
  });

  describe("elsewhere, the browser check and download are unchanged", () => {
    beforeEach(() => jest.mocked(canSpeak).mockClear());
    afterEach(restoreNavigator);

    it("a desktop with WebGPU reports it for the privacy line, as before", () => {
      fakeNavigator(MAC_UA, 0);
      const { result } = renderHook(() => useVoiceReply());
      expect(result.current.deviceCanSpeak).toBe(true);
    });

    it("a Mac with no touch screen still checks the browser and starts the download", async () => {
      fakeNavigator(MAC_UA, 0);
      const { result } = renderHook(() => useVoiceReply());

      act(() => result.current.prime({ recording: true }));
      await flush();

      expect(canSpeak).toHaveBeenCalledTimes(1);
      expect(mockEngine.load).toHaveBeenCalledTimes(1);
    });

    it("an iPad that reports itself as a Mac but has touch is treated as an iPad", async () => {
      fakeNavigator(MAC_UA, 5);
      const { result } = renderHook(() => useVoiceReply());

      act(() => result.current.prime({ recording: true }));
      await flush();

      expect(canSpeak).not.toHaveBeenCalled();
      expect(mockEngine.load).not.toHaveBeenCalled();
    });

    it("Android with a fine pointer (no coarse pointer reported) still checks the browser and starts the download", async () => {
      fakeNavigator(ANDROID_UA, 5);
      mockSupport.cached = true;
      const { result } = renderHook(() => useVoiceReply());

      act(() => result.current.prime({ recording: true }));
      await flush();

      expect(canSpeak).toHaveBeenCalledTimes(1);
      expect(mockEngine.load).toHaveBeenCalledTimes(1);
    });
  });

  describe("on an Android phone or tablet (a coarse pointer, not Apple)", () => {
    let session: { type: string };
    beforeEach(() => {
      fakeNavigator(ANDROID_UA, 5);
      setPointer(true);
      session = { type: "auto" };
      Object.defineProperty(navigator, "audioSession", { value: session, configurable: true });
      jest.mocked(canSpeak).mockClear();
    });
    afterEach(() => {
      restoreNavigator();
      delete (navigator as unknown as { audioSession?: unknown }).audioSession;
    });

    it("the browser check is never asked, even where WebGPU is there", async () => {
      const requestAdapter = jest.fn(async () => ({}));
      Object.defineProperty(navigator, "gpu", { value: { requestAdapter }, configurable: true });
      const { result } = renderHook(() => useVoiceReply());

      act(() => result.current.prime({ recording: true }));
      await flush();

      expect(canSpeak).not.toHaveBeenCalled();
      expect(requestAdapter).not.toHaveBeenCalled();
    });

    it("at the mic tap: no offer, no download, no model load and no AudioContext", async () => {
      const { result } = renderHook(() => useVoiceReply());

      act(() => result.current.prime({ recording: true }));
      await flush();

      expect(mockEngine.load).not.toHaveBeenCalled();
      expect(mockEngine.onProgress).not.toHaveBeenCalled();
      expect(result.current.status).toBeNull();
      expect(FakeAudioContext.made).toBe(0);
      expect(session.type).toBe("auto");
    });

    it("on mobile data it still makes no offer: a phone is never asked, it is simply written out", async () => {
      setConnection({ type: "cellular" });
      const { result } = renderHook(() => useVoiceReply());

      act(() => result.current.prime({ recording: true }));
      await flush();

      expect(result.current.status).toBeNull();
      expect(mockEngine.load).not.toHaveBeenCalled();
    });

    it("with the voice already cached, still never loads it", async () => {
      mockSupport.cached = true;
      const { result } = renderHook(() => useVoiceReply());

      act(() => result.current.prime({ recording: true }));
      await flush();
      act(() => result.current.prime());
      await flush();

      expect(mockEngine.load).not.toHaveBeenCalled();
      expect(result.current.status).toBeNull();
      expect(FakeAudioContext.made).toBe(0);
    });

    it("a spoken question: fails at once, with no download, no speech and no AudioContext", async () => {
      const { result } = renderHook(() => useVoiceReply());
      act(() => result.current.prime({ recording: true }));
      await flush();

      act(() => result.current.begin(KEY));
      await flush();
      act(() => result.current.feed("One sentence here. And a second."));
      act(() => result.current.finish("One sentence here. And a second."));
      await flush();

      expect(lastPhase(result)).toBe("failed");
      expect(result.current.supported).toBe(false);
      expect(mockEngine.load).not.toHaveBeenCalled();
      expect(mockEngine.speak).not.toHaveBeenCalled();
      expect(mockPlayers).toHaveLength(0);
      expect(FakeAudioContext.made).toBe(0);
    });

    it("the device does not report WebGPU for the privacy line, even where it is there, while the voice is off", async () => {
      Object.defineProperty(navigator, "gpu", { value: { requestAdapter: async () => ({}) }, configurable: true });
      const { result } = renderHook(() => useVoiceReply());
      act(() => result.current.prime({ recording: true }));
      await flush();

      expect(result.current.deviceCanSpeak).toBe(false);
      expect(result.current.supported).toBe(false);
    });
  });

  describe("the voice cache on a phone or tablet", () => {
    const VOICE_URL = `https://huggingface.co/${KOKORO_MODEL}/resolve/main/onnx/model_q8f16.onnx`;
    const OTHER_URL = "https://huggingface.co/someone/else/resolve/main/model.onnx";
    let store: Record<string, string[]>;

    /** Cache Storage with the voice's files and another model's, as a browser that downloaded the voice before has it. */
    function fakeCachesWithVoice() {
      store = {
        "transformers-cache": [VOICE_URL, OTHER_URL],
        "experimental_transformers-hash-cache": [VOICE_URL],
        "kokoro-voices": ["https://example.com/voices/af_heart.bin"],
      };
      const api = {
        has: async (name: string) => name in store,
        open: async (name: string) => ({
          keys: async () => (store[name] ?? []).map((url) => ({ url })),
          delete: async (request: { url: string }) => {
            const list = store[name] ?? [];
            const at = list.indexOf(request.url);
            if (at < 0) return false;
            list.splice(at, 1);
            return true;
          },
        }),
        delete: async (name: string) => {
          if (!(name in store)) return false;
          delete store[name];
          return true;
        },
      };
      Object.defineProperty(globalThis, "caches", { value: api, configurable: true });
    }

    afterEach(() => {
      restoreNavigator();
      delete (globalThis as unknown as { caches?: unknown }).caches;
    });

    it("on an iPhone, mounting the hook deletes the voice's files and the voices cache, and leaves the other model", async () => {
      fakeNavigator(IPHONE_UA, 5);
      fakeCachesWithVoice();
      renderHook(() => useVoiceReply());
      await flush();

      expect(store["transformers-cache"]).toEqual([OTHER_URL]);
      expect(store["experimental_transformers-hash-cache"]).toEqual([]);
      expect(store).not.toHaveProperty("kokoro-voices");
    });

    it("on an Android phone, the same clearing happens", async () => {
      fakeNavigator(ANDROID_UA, 5);
      setPointer(true);
      fakeCachesWithVoice();
      renderHook(() => useVoiceReply());
      await flush();

      expect(store["transformers-cache"]).toEqual([OTHER_URL]);
      expect(store).not.toHaveProperty("kokoro-voices");
    });

    it("on a desktop, nothing is deleted", async () => {
      fakeNavigator(MAC_UA, 0);
      fakeCachesWithVoice();
      renderHook(() => useVoiceReply());
      await flush();

      expect(store["transformers-cache"]).toEqual([VOICE_URL, OTHER_URL]);
      expect(store["experimental_transformers-hash-cache"]).toEqual([VOICE_URL]);
      expect(store["kokoro-voices"]).toEqual(["https://example.com/voices/af_heart.bin"]);
    });
  });

  describe("a laptop with a touchscreen (a fine pointer, so it is a computer)", () => {
    beforeEach(() => jest.mocked(canSpeak).mockClear());
    afterEach(restoreNavigator);

    it("still checks the browser, starts the download and speaks", async () => {
      fakeNavigator(WINDOWS_CHROME_UA, 5);
      setPointer(false);
      const { result } = renderHook(() => useVoiceReply());

      act(() => result.current.prime({ recording: true }));
      await flush();

      expect(canSpeak).toHaveBeenCalledTimes(1);
      expect(mockEngine.load).toHaveBeenCalledTimes(1);
      expect(result.current.supported).toBe(true);
    });

    it("a spoken question on it is answered out loud, not written out", async () => {
      fakeNavigator(WINDOWS_CHROME_UA, 5);
      setPointer(false);
      const { result } = await readyHook();

      act(() => result.current.begin(KEY));
      await flush();
      act(() => result.current.finish("One sentence here."));
      await flush();

      expect(result.current.supported).toBe(true);
      expect(lastPhase(result)).not.toBe("failed");
      expect(mockEngine.texts()).toEqual(["One sentence here."]);
    });
  });

  describe("the crash guard: a page that died while speaking", () => {
    const MARK = "titus-voice";
    const marked = () => window.sessionStorage.getItem(MARK);

    beforeEach(() => {
      window.sessionStorage.clear();
    });
    afterEach(() => {
      window.sessionStorage.clear();
    });

    it("leaves a mark while the reply speaks, and wipes it once the reply is heard through", async () => {
      const { result } = await readyHook();
      act(() => result.current.begin(KEY));
      await flush();
      act(() => result.current.finish("One here."));
      expect(marked()).toBe("speaking");

      act(() => player().opts.onDone());

      expect(marked()).toBeNull();
    });

    it("wipes the mark when the visitor stops the reply part way through", async () => {
      const { result } = await readyHook();
      act(() => result.current.begin(KEY));
      await flush();
      act(() => result.current.feed("One here. Two"));
      expect(marked()).toBe("speaking");

      act(() => result.current.stop());

      expect(marked()).toBeNull();
    });

    it("wipes the mark when the visitor has read the reply instead of hearing it", async () => {
      const { result } = await readyHook();
      act(() => result.current.begin(KEY));
      await flush();
      act(() => result.current.finish("One here."));
      expect(marked()).toBe("speaking");

      act(() => result.current.justRead());

      expect(marked()).toBeNull();
    });

    it("wipes the mark when the voice stalls and the reply is written out", async () => {
      const { result } = await readyHook();
      act(() => result.current.begin(KEY));
      await flush();
      act(() => result.current.feed("One here. Two"));

      act(() => player().opts.onStall());

      expect(marked()).toBeNull();
    });

    it("wipes the mark when a sentence fails to be made", async () => {
      const { result } = await readyHook();
      act(() => result.current.begin(KEY));
      await flush();
      act(() => result.current.finish("One here."));
      expect(marked()).toBe("speaking");

      await act(async () => mockEngine.spoken[0].reject(new Error("worker error")));

      expect(marked()).toBeNull();
    });

    it("wipes the mark when the page is hidden, since leaving a page is not a crash", async () => {
      const { result } = await readyHook();
      act(() => result.current.begin(KEY));
      await flush();
      act(() => result.current.finish("One here."));
      expect(marked()).toBe("speaking");

      act(() => window.dispatchEvent(new Event("pagehide")));

      expect(marked()).toBeNull();
    });

    it("keeps an off mark when the page is hidden: the voice stays off for the visit", async () => {
      window.sessionStorage.setItem(MARK, "off");
      renderHook(() => useVoiceReply());

      act(() => window.dispatchEvent(new Event("pagehide")));

      expect(marked()).toBe("off");
    });

    it("leaves no mark for a reply that never starts speaking (the voice is still loading)", async () => {
      mockSupport.cached = true;
      const { result } = renderHook(() => useVoiceReply());
      act(() => result.current.prime());
      await flush();
      act(() => result.current.begin(KEY));
      await flush();

      expect(lastPhase(result)).toBe("loading");
      expect(marked()).toBeNull();
    });

    it("with empty storage, a spoken reply is read out as before, and marks the tab while it speaks", async () => {
      const { result } = await readyHook();
      act(() => result.current.begin(KEY));
      await flush();

      expect(result.current.supported).toBe(true);
      expect(lastPhase(result)).toBe("speaking");
      expect(mockPlayers).toHaveLength(1);
      expect(FakeAudioContext.made).toBe(1);
      expect(marked()).toBe("speaking");
    });

    it("a speaking mark left by an earlier page: the voice is off, and the next spoken reply is written out", async () => {
      window.sessionStorage.setItem(MARK, "speaking");
      const { result } = await readyHook();

      expect(result.current.supported).toBe(false);
      expect(marked()).toBe("off");

      act(() => result.current.begin(KEY));
      await flush();
      expect(lastPhase(result)).toBe("failed");
      act(() => result.current.finish("One here."));

      expect(mockPlayers).toHaveLength(0);
      expect(mockEngine.speak).not.toHaveBeenCalled();
    });

    it("does not prime the audio on a page that comes after a crash mid-speech", async () => {
      window.sessionStorage.setItem(MARK, "speaking");
      const { result } = renderHook(() => useVoiceReply());

      act(() => result.current.prime());
      await flush();

      expect(FakeAudioContext.made).toBe(0);
      expect(marked()).toBe("off");
    });

    it("keeps the voice off for every spoken reply in the visit once a page has died", async () => {
      window.sessionStorage.setItem(MARK, "off");
      const { result } = await readyHook();

      act(() => result.current.begin(KEY));
      await flush();
      expect(lastPhase(result)).toBe("failed");

      act(() => result.current.begin("reply-2"));
      await flush();
      expect(lastPhase(result)).toBe("failed");
      expect(mockPlayers).toHaveLength(0);
    });

  });
});

/** Pretend to be a given browser. Own properties on `navigator` shadow the real getters; `restoreNavigator` removes them. */
function fakeNavigator(userAgent: string, maxTouchPoints: number) {
  Object.defineProperty(navigator, "userAgent", { value: userAgent, configurable: true });
  Object.defineProperty(navigator, "maxTouchPoints", { value: maxTouchPoints, configurable: true });
}

function restoreNavigator() {
  delete (navigator as { userAgent?: string }).userAgent;
  delete (navigator as { maxTouchPoints?: number }).maxTouchPoints;
}

const IPHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";
const IPAD_UA = "Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";
const MAC_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15";
const WINDOWS_CHROME_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const ANDROID_UA = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36";

describe("isAppleTouchDevice", () => {
  afterEach(restoreNavigator);

  it.each([
    ["an iPhone", IPHONE_UA, 5, true],
    ["an iPad", IPAD_UA, 5, true],
    ["an iPad that says Macintosh but has touch (iPadOS)", MAC_UA, 5, true],
    ["a Mac with no touch screen", MAC_UA, 0, false],
    ["desktop Chrome on Windows", WINDOWS_CHROME_UA, 0, false],
    ["Android", ANDROID_UA, 5, false],
  ])("%s", (_name, userAgent, maxTouchPoints, expected) => {
    fakeNavigator(userAgent, maxTouchPoints);
    expect(isAppleTouchDevice()).toBe(expected);
  });
});

describe("isHandheld", () => {
  let originalMatchMedia: typeof window.matchMedia;
  beforeEach(() => {
    originalMatchMedia = window.matchMedia;
  });
  afterEach(() => {
    window.matchMedia = originalMatchMedia;
    restoreNavigator();
  });

  it.each([
    ["an iPhone (Apple, touch)", IPHONE_UA, 5, false, true],
    ["an iPad (Apple, touch)", IPAD_UA, 5, false, true],
    ["an iPad that says Macintosh but has touch", MAC_UA, 5, false, true],
    ["an Android phone with a finger pointer", ANDROID_UA, 5, true, true],
    ["an Android tablet with a finger pointer", ANDROID_UA, 5, true, true],
    ["an Android device with a mouse (fine pointer)", ANDROID_UA, 5, false, false],
    ["a Windows laptop with a touchscreen (fine pointer)", WINDOWS_CHROME_UA, 5, false, false],
    ["a Mac with no touch screen", MAC_UA, 0, false, false],
    ["desktop Chrome on Windows", WINDOWS_CHROME_UA, 0, false, false],
  ])("%s", (_name, userAgent, maxTouchPoints, coarse, expected) => {
    fakeNavigator(userAgent, maxTouchPoints);
    setPointer(coarse);
    expect(isHandheld()).toBe(expected);
  });

  it("is false when matchMedia is missing and the browser is not Apple", () => {
    fakeNavigator(WINDOWS_CHROME_UA, 0);
    (window as unknown as { matchMedia?: unknown }).matchMedia = undefined;
    expect(isHandheld()).toBe(false);
  });

  it("is false when matchMedia throws, rather than breaking the page", () => {
    fakeNavigator(WINDOWS_CHROME_UA, 0);
    window.matchMedia = jest.fn(() => {
      throw new Error("unsupported media query");
    }) as unknown as typeof window.matchMedia;
    expect(isHandheld()).toBe(false);
  });

  it("is true for an iPhone even when matchMedia is missing: the Apple check does not need it", () => {
    fakeNavigator(IPHONE_UA, 5);
    (window as unknown as { matchMedia?: unknown }).matchMedia = undefined;
    expect(isHandheld()).toBe(true);
  });

  it("useHandheld reports the same answer to a component", () => {
    fakeNavigator(ANDROID_UA, 5);
    setPointer(true);
    const { result } = renderHook(() => useHandheld());
    expect(result.current).toBe(true);
  });

  it("useHandheld is false on a computer", () => {
    fakeNavigator(WINDOWS_CHROME_UA, 0);
    setPointer(false);
    const { result } = renderHook(() => useHandheld());
    expect(result.current).toBe(false);
  });
});

describe("LaptopVoiceNote", () => {
  it("says to ask out loud on a laptop to hear the voice", () => {
    render(<LaptopVoiceNote />);
    expect(screen.getByText("Want to hear me speak? Ask me out loud on a laptop.")).toBeInTheDocument();
  });
});

describe("the voice pieces", () => {
  it("SpokenTag reads “spoken”", () => {
    render(<SpokenTag />);
    expect(screen.getByText("spoken")).toBeInTheDocument();
  });

  it("ThinkingVoiceLine says it will answer out loud, and the first-time step shows the real numbers", () => {
    const { rerender } = render(<ThinkingVoiceLine />);
    expect(screen.getByText("You asked out loud, so I’ll answer out loud.")).toBeInTheDocument();
    expect(screen.queryByText(/First time only/)).toBeNull();

    rerender(<ThinkingVoiceLine download={{ progress: 38, loadedMb: 65 }} />);
    expect(screen.getByText("Getting my voice ready").parentElement).toHaveTextContent(/^Getting my voice ready · 38%$/);
    expect(
      screen.getByText("First time only: 65 of 172 MB. Your browser keeps it, so next time I answer straight away.")
    ).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "38");
  });

  describe("SpeakingStrip", () => {
    it("the late strip's ✕ is a 44px target on a phone", () => {
      const noop = () => {};
      render(<SpeakingStrip phase="late" progress={0} still={false} onStop={noop} onJustRead={noop} onHear={noop} onDismiss={noop} />);
      expect(screen.getByRole("button", { name: "Dismiss" })).toHaveClass("max-[640px]:min-h-[44px]", "max-[640px]:min-w-[44px]");
    });

    const noop = () => {};
    const props = { progress: 0, still: false, onStop: noop, onJustRead: noop, onHear: noop, onDismiss: noop };

    it("speaking: bars, “Speaking”, “type to cut in” and Stop", () => {
      const onStop = jest.fn();
      render(<SpeakingStrip {...props} phase="speaking" onStop={onStop} />);
      expect(screen.getByRole("status")).toHaveTextContent("Speaking");
      expect(screen.getByText("type to cut in")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Stop speaking" }));
      expect(onStop).toHaveBeenCalled();
    });

    it("the bars move, except with reduced motion, where they have no animation class", () => {
      const { container, rerender } = render(<SpeakingStrip {...props} phase="speaking" />);
      const bars = () => Array.from(container.querySelectorAll("[data-voice-bars] > span"));
      expect(bars()).toHaveLength(5);
      bars().forEach((bar) => expect(bar).toHaveClass("voice-bar-move"));

      rerender(<SpeakingStrip {...props} phase="speaking" still />);
      bars().forEach((bar) => expect(bar.className).not.toMatch(/voice-bar-move|animate/));
    });

    it("loading: the percentage, “I’ll read it out as soon as it’s in.” and Just read", () => {
      const onJustRead = jest.fn();
      const { container } = render(<SpeakingStrip {...props} phase="loading" progress={86} onJustRead={onJustRead} />);
      expect(container).toHaveTextContent("Getting my voice ready · 86%");
      expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "86");
      expect(screen.getByText("I’ll read it out as soon as it’s in.")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Just read" }));
      expect(onJustRead).toHaveBeenCalled();
    });

    it("late: “My voice is ready.”, Hear this reply, and a dismiss ✕", () => {
      const onHear = jest.fn();
      const onDismiss = jest.fn();
      render(<SpeakingStrip {...props} phase="late" onHear={onHear} onDismiss={onDismiss} />);
      expect(screen.getByText("My voice is ready.")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Hear this reply" }));
      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
      expect(onHear).toHaveBeenCalled();
      expect(onDismiss).toHaveBeenCalled();
    });

    describe("the silent-mode hint", () => {
      const HINT = "Can’t hear anything? Turn off silent mode.";
      afterEach(restoreNavigator);

      it("speaking on an iPhone: shows the hint", () => {
        fakeNavigator(IPHONE_UA, 5);
        render(<SpeakingStrip {...props} phase="speaking" />);
        expect(screen.getByText(HINT)).toBeInTheDocument();
      });

      it("speaking on a desktop: no hint", () => {
        fakeNavigator(WINDOWS_CHROME_UA, 0);
        render(<SpeakingStrip {...props} phase="speaking" />);
        expect(screen.queryByText(HINT)).toBeNull();
      });

      it.each(["loading", "late"] as const)("%s on an iPhone: no hint", (phase) => {
        fakeNavigator(IPHONE_UA, 5);
        render(<SpeakingStrip {...props} phase={phase} />);
        expect(screen.queryByText(HINT)).toBeNull();
      });
    });
  });

  it("DownloadOffer: the 172 MB question, with 44px answers", () => {
    const onAnswer = jest.fn();
    render(<DownloadOffer onAnswer={onAnswer} />);
    expect(screen.getByText("I can answer out loud. It’s a one-off 172 MB download, best on Wi-Fi.")).toBeInTheDocument();
    const yes = screen.getByRole("button", { name: "Speak replies" });
    const no = screen.getByRole("button", { name: "Text is fine" });
    expect(yes).toHaveClass("min-h-[44px]");
    expect(no).toHaveClass("min-h-[44px]");
    fireEvent.click(yes);
    fireEvent.click(no);
    expect(onAnswer.mock.calls).toEqual([[true], [false]]);
  });

  it("HearAgainButton reads “hear again”", () => {
    const onClick = jest.fn();
    render(<HearAgainButton onClick={onClick} />);
    fireEvent.click(screen.getByRole("button", { name: "hear again" }));
    expect(screen.getByText("hear again")).toBeInTheDocument();
    expect(onClick).toHaveBeenCalled();
  });

  describe("VoiceFallbackLine", () => {
    afterEach(restoreNavigator);

    it("says the voice couldn’t keep up on a computer", () => {
      fakeNavigator(WINDOWS_CHROME_UA, 0);
      render(<VoiceFallbackLine />);
      expect(screen.getByText("My voice couldn’t keep up on this device, so this one’s written out.")).toBeInTheDocument();
      expect(screen.queryByText(/phone or tablet/)).toBeNull();
    });

    it("on an iPhone, invites a laptop and says the phone writes its replies out", () => {
      fakeNavigator(IPHONE_UA, 5);
      render(<VoiceFallbackLine />);
      expect(screen.getByRole("status")).toHaveTextContent(
        "Want to hear me speak? Ask me out loud on a laptop. On a phone or tablet, I write my replies out."
      );
      expect(screen.queryByText(/couldn’t keep up/)).toBeNull();
      expect(screen.queryByText(/iPhone or iPad yet/)).toBeNull();
    });

    it("on an iPad, gives the same phone-or-tablet wording", () => {
      fakeNavigator(IPAD_UA, 5);
      render(<VoiceFallbackLine />);
      expect(screen.getByText("Want to hear me speak? Ask me out loud on a laptop. On a phone or tablet, I write my replies out.")).toBeInTheDocument();
    });

    it("on an Android phone (a coarse pointer), gives the same phone-or-tablet wording", () => {
      fakeNavigator(ANDROID_UA, 5);
      setPointer(true);
      render(<VoiceFallbackLine />);
      expect(screen.getByText("Want to hear me speak? Ask me out loud on a laptop. On a phone or tablet, I write my replies out.")).toBeInTheDocument();
      expect(screen.queryByText(/couldn’t keep up/)).toBeNull();
    });

    it("on a laptop with a touchscreen, keeps the computer wording", () => {
      fakeNavigator(WINDOWS_CHROME_UA, 5);
      setPointer(false);
      render(<VoiceFallbackLine />);
      expect(screen.getByText("My voice couldn’t keep up on this device, so this one’s written out.")).toBeInTheDocument();
    });
  });
});
