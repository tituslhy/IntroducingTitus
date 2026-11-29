import { CRASH_KEY, clearSpeaking, markSpeaking, tabStorage, voiceOffAfterCrash } from "@/lib/voice-reply/crash-guard";

/** A store that keeps its items in a Map, and records the calls made to it, as sessionStorage would. */
function fakeStore(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial));
  return {
    items,
    getItem: jest.fn((key: string) => items.get(key) ?? null),
    setItem: jest.fn((key: string, value: string) => void items.set(key, value)),
    removeItem: jest.fn((key: string) => void items.delete(key)),
  };
}

const broken = () => ({
  getItem: () => {
    throw new Error("blocked");
  },
  setItem: () => {
    throw new Error("blocked");
  },
  removeItem: () => {
    throw new Error("blocked");
  },
});

describe("CRASH_KEY", () => {
  it("is the one key the voice keeps in sessionStorage", () => {
    expect(CRASH_KEY).toBe("titus-voice");
  });
});

describe("voiceOffAfterCrash", () => {
  it("is false with no storage at all, missing or null", () => {
    expect(voiceOffAfterCrash(null)).toBe(false);
    expect(voiceOffAfterCrash(undefined)).toBe(false);
  });

  it("is false in a tab that has never spoken, and writes nothing", () => {
    const store = fakeStore();
    expect(voiceOffAfterCrash(store)).toBe(false);
    expect(store.setItem).not.toHaveBeenCalled();
    expect(store.items.has(CRASH_KEY)).toBe(false);
  });

  it("turns a speaking mark into off, and reports a crash", () => {
    const store = fakeStore({ [CRASH_KEY]: "speaking" });
    expect(voiceOffAfterCrash(store)).toBe(true);
    expect(store.items.get(CRASH_KEY)).toBe("off");
  });

  it("keeps an off mark, and keeps reporting it, so the voice stays off for the visit", () => {
    const store = fakeStore({ [CRASH_KEY]: "off" });
    expect(voiceOffAfterCrash(store)).toBe(true);
    expect(voiceOffAfterCrash(store)).toBe(true);
    expect(store.items.get(CRASH_KEY)).toBe("off");
    expect(store.setItem).not.toHaveBeenCalled();
  });

  it("ignores any other value, and leaves it alone", () => {
    const store = fakeStore({ [CRASH_KEY]: "idle" });
    expect(voiceOffAfterCrash(store)).toBe(false);
    expect(store.items.get(CRASH_KEY)).toBe("idle");
    expect(store.setItem).not.toHaveBeenCalled();
  });

  it("is false, rather than throwing, when reading the store throws", () => {
    expect(() => voiceOffAfterCrash(broken())).not.toThrow();
    expect(voiceOffAfterCrash(broken())).toBe(false);
  });

  it("still reports a crash, rather than throwing, when the mark cannot be turned into off", () => {
    const store = fakeStore({ [CRASH_KEY]: "speaking" });
    store.setItem.mockImplementation(() => {
      throw new Error("quota");
    });
    expect(() => voiceOffAfterCrash(store)).not.toThrow();
    expect(voiceOffAfterCrash(store)).toBe(true);
  });
});

describe("markSpeaking", () => {
  it("does nothing with no storage, and does not throw", () => {
    expect(() => markSpeaking(null)).not.toThrow();
    expect(() => markSpeaking(undefined)).not.toThrow();
  });

  it("leaves a speaking mark in a tab that has none", () => {
    const store = fakeStore();
    markSpeaking(store);
    expect(store.items.get(CRASH_KEY)).toBe("speaking");
  });

  it("never overwrites an off mark, so a visit that crashed stays off", () => {
    const store = fakeStore({ [CRASH_KEY]: "off" });
    markSpeaking(store);
    expect(store.items.get(CRASH_KEY)).toBe("off");
    expect(store.setItem).not.toHaveBeenCalled();
  });

  it("does not throw when the store throws", () => {
    expect(() => markSpeaking(broken())).not.toThrow();
  });
});

describe("clearSpeaking", () => {
  it("does nothing with no storage, and does not throw", () => {
    expect(() => clearSpeaking(null)).not.toThrow();
    expect(() => clearSpeaking(undefined)).not.toThrow();
  });

  it("wipes a speaking mark", () => {
    const store = fakeStore({ [CRASH_KEY]: "speaking" });
    clearSpeaking(store);
    expect(store.items.has(CRASH_KEY)).toBe(false);
  });

  it("keeps an off mark: a crash is not undone by a reply that stops", () => {
    const store = fakeStore({ [CRASH_KEY]: "off" });
    clearSpeaking(store);
    expect(store.items.get(CRASH_KEY)).toBe("off");
    expect(store.removeItem).not.toHaveBeenCalled();
  });

  it("does not touch an empty tab", () => {
    const store = fakeStore();
    clearSpeaking(store);
    expect(store.removeItem).not.toHaveBeenCalled();
  });

  it("does not throw when the store throws", () => {
    expect(() => clearSpeaking(broken())).not.toThrow();
  });
});

describe("the mark across a page's life", () => {
  it("a reply that stops normally leaves nothing for the next page to find", () => {
    const store = fakeStore();
    markSpeaking(store);
    clearSpeaking(store);
    expect(voiceOffAfterCrash(store)).toBe(false);
  });

  it("a reply still speaking when the page dies is found by the next page, which then keeps the voice off", () => {
    const store = fakeStore();
    markSpeaking(store);
    // No clearSpeaking: the page died mid-speech.
    expect(voiceOffAfterCrash(store)).toBe(true);
    expect(voiceOffAfterCrash(store)).toBe(true);
  });
});

describe("tabStorage", () => {
  it("is this tab's sessionStorage", () => {
    expect(tabStorage()).toBe(window.sessionStorage);
  });

  it("works with the real sessionStorage: a mark written through it is there to be read", () => {
    window.sessionStorage.clear();
    markSpeaking(tabStorage());
    expect(window.sessionStorage.getItem(CRASH_KEY)).toBe("speaking");
    expect(voiceOffAfterCrash(tabStorage())).toBe(true);
    expect(window.sessionStorage.getItem(CRASH_KEY)).toBe("off");
    window.sessionStorage.clear();
  });

  it("is null where reading sessionStorage throws (blocked storage), so the voice runs without a safety net", () => {
    const original = Object.getOwnPropertyDescriptor(window, "sessionStorage");
    Object.defineProperty(window, "sessionStorage", {
      configurable: true,
      get() {
        throw new Error("SecurityError: storage is blocked");
      },
    });
    try {
      expect(tabStorage()).toBeNull();
      expect(() => markSpeaking(tabStorage())).not.toThrow();
      expect(voiceOffAfterCrash(tabStorage())).toBe(false);
    } finally {
      if (original) Object.defineProperty(window, "sessionStorage", original);
      else delete (window as unknown as { sessionStorage?: unknown }).sessionStorage;
    }
    expect(tabStorage()).toBe(window.sessionStorage);
  });
});
