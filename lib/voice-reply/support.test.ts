import { canSpeak, clearVoiceCache, isVoiceCached, needsDownloadOffer } from "@/lib/voice-reply/support";

const MODEL_URL = "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/onnx/model.onnx";

describe("canSpeak", () => {
  it("says no when the browser has no WebGPU", async () => {
    expect(await canSpeak({})).toBe(false);
  });

  it("says no when WebGPU hands back no adapter", async () => {
    expect(await canSpeak({ gpu: { requestAdapter: async () => null } })).toBe(false);
  });

  it("says no when asking for an adapter fails", async () => {
    const gpu = { requestAdapter: async () => Promise.reject(new Error("blocked")) };
    expect(await canSpeak({ gpu })).toBe(false);
  });

  it("says no when asking for an adapter throws straight away", async () => {
    const gpu = {
      requestAdapter: () => {
        throw new Error("blocked");
      },
    };
    expect(await canSpeak({ gpu })).toBe(false);
  });

  it("says yes when an adapter comes back", async () => {
    expect(await canSpeak({ gpu: { requestAdapter: async () => ({}) } })).toBe(true);
  });
});

/** A stand-in for Cache Storage that remembers which cache was opened and which URL was asked for. */
function fakeCaches(hit: boolean) {
  const opened: string[] = [];
  const matched: string[] = [];
  const api = {
    open: async (name: string) => {
      opened.push(name);
      return {
        match: async (url: string) => {
          matched.push(url);
          return hit ? ({} as Response) : undefined;
        },
      };
    },
  } as unknown as CacheStorage;
  return { api, opened, matched };
}

describe("isVoiceCached", () => {
  it("says yes when the model file is in the cache", async () => {
    expect(await isVoiceCached(fakeCaches(true).api, MODEL_URL)).toBe(true);
  });

  it("says no when the model file is not in the cache", async () => {
    expect(await isVoiceCached(fakeCaches(false).api, MODEL_URL)).toBe(false);
  });

  it("looks in the cache transformers.js writes to, for the model's own URL", async () => {
    const fake = fakeCaches(true);
    await isVoiceCached(fake.api, MODEL_URL);
    expect(fake.opened).toEqual(["transformers-cache"]);
    expect(fake.matched).toEqual([MODEL_URL]);
  });

  it("says no when the browser has no Cache Storage", async () => {
    expect(await isVoiceCached(undefined, MODEL_URL)).toBe(false);
  });

  it("says no when opening the cache fails", async () => {
    const api = {
      open: async () => Promise.reject(new Error("denied")),
    } as unknown as CacheStorage;
    expect(await isVoiceCached(api, MODEL_URL)).toBe(false);
  });
});

describe("needsDownloadOffer", () => {
  const roomy = { coarsePointer: false, cached: false };

  it("never asks when the voice is already downloaded", () => {
    expect(
      needsDownloadOffer({
        coarsePointer: true,
        connection: { type: "cellular", saveData: true },
        cached: true,
      }),
    ).toBe(false);
  });

  it("asks on a phone-like touch screen", () => {
    expect(needsDownloadOffer({ ...roomy, coarsePointer: true })).toBe(true);
  });

  it("asks on a mobile data connection even with a mouse", () => {
    expect(needsDownloadOffer({ ...roomy, connection: { type: "cellular" } })).toBe(true);
  });

  it("asks when the visitor has asked the browser to save data", () => {
    expect(needsDownloadOffer({ ...roomy, connection: { saveData: true } })).toBe(true);
  });

  it("does not ask on a mouse and wifi", () => {
    expect(needsDownloadOffer({ ...roomy, connection: { type: "wifi", saveData: false } })).toBe(false);
  });

  it("does not ask when the browser says nothing about the connection", () => {
    expect(needsDownloadOffer(roomy)).toBe(false);
  });
});

/**
 * A stand-in for Cache Storage: `store` maps each cache's name to the addresses it holds. Deleting an entry or a whole
 * cache is recorded, so a test can say exactly what went.
 */
function fakeCacheStorage(store: Record<string, string[]>, fail: "has" | "delete" | null = null) {
  const deletedEntries: string[] = [];
  const deletedCaches: string[] = [];
  const api = {
    has: async (name: string) => {
      if (fail === "has") throw new Error("storage blocked");
      return name in store;
    },
    open: async (name: string) => ({
      keys: async () => (store[name] ?? []).map((url) => ({ url })),
      delete: async (request: { url: string }) => {
        if (fail === "delete") throw new Error("storage blocked");
        const list = store[name] ?? [];
        const at = list.indexOf(request.url);
        if (at < 0) return false;
        list.splice(at, 1);
        deletedEntries.push(`${name} ${request.url}`);
        return true;
      },
    }),
    delete: async (name: string) => {
      if (!(name in store)) return false;
      delete store[name];
      deletedCaches.push(name);
      return true;
    },
  } as unknown as CacheStorage;
  return { api, store, deletedEntries, deletedCaches };
}

const MODEL_REPO = "tituslhy/Kokoro-82M-v1.0-ONNX-webgpu";
const MODEL_ENTRY = `https://huggingface.co/${MODEL_REPO}/resolve/main/onnx/model_q8f16.onnx`;
const TOKENIZER_ENTRY = `https://huggingface.co/${MODEL_REPO}/resolve/main/tokenizer.json`;
const HASH_ENTRY = `https://huggingface.co/${MODEL_REPO}/resolve/main/config.json`;

describe("clearVoiceCache", () => {
  it("deletes the model's entries from transformers-cache and the hash cache, and the kokoro voices cache, counting each", async () => {
    const fake = fakeCacheStorage({
      "transformers-cache": [MODEL_ENTRY, TOKENIZER_ENTRY, "https://huggingface.co/someone/else/resolve/main/model.onnx"],
      "experimental_transformers-hash-cache": [HASH_ENTRY],
      "kokoro-voices": ["https://example.com/voices/af_heart.bin"],
    });
    expect(await clearVoiceCache(fake.api, MODEL_REPO)).toBe(4);
    expect(fake.store["transformers-cache"]).toEqual(["https://huggingface.co/someone/else/resolve/main/model.onnx"]);
    expect(fake.store["experimental_transformers-hash-cache"]).toEqual([]);
    expect(fake.store["kokoro-voices"]).toBeUndefined();
    expect(fake.deletedCaches).toEqual(["kokoro-voices"]);
  });

  it("leaves other cached files alone, including other caches of this site", async () => {
    const fake = fakeCacheStorage({
      "transformers-cache": ["https://huggingface.co/someone/else/resolve/main/model.onnx"],
      "app-shell": [MODEL_ENTRY, "/index.html"],
    });
    expect(await clearVoiceCache(fake.api, MODEL_REPO)).toBe(0);
    expect(fake.store["transformers-cache"]).toEqual(["https://huggingface.co/someone/else/resolve/main/model.onnx"]);
    expect(fake.store["app-shell"]).toEqual([MODEL_ENTRY, "/index.html"]);
    expect(fake.deletedEntries).toEqual([]);
  });

  it("matches the whole model repo, so a repo whose name only starts the same is not deleted", async () => {
    const shorter = `https://huggingface.co/tituslhy/Kokoro-82M-v1.0-ONNX/resolve/main/onnx/model.onnx`;
    const fake = fakeCacheStorage({ "transformers-cache": [shorter, MODEL_ENTRY] });
    expect(await clearVoiceCache(fake.api, MODEL_REPO)).toBe(1);
    expect(fake.store["transformers-cache"]).toEqual([shorter]);
  });

  it("skips a cache that does not exist, without creating it", async () => {
    const fake = fakeCacheStorage({ "transformers-cache": [MODEL_ENTRY] });
    expect(await clearVoiceCache(fake.api, MODEL_REPO)).toBe(1);
    expect(fake.store).toEqual({ "transformers-cache": [] });
  });

  it("removes the kokoro voices cache whole, even when it holds nothing from the model", async () => {
    const fake = fakeCacheStorage({ "kokoro-voices": ["https://example.com/voices/af_heart.bin", "https://example.com/voices/am_puck.bin"] });
    expect(await clearVoiceCache(fake.api, MODEL_REPO)).toBe(1);
    expect(fake.deletedCaches).toEqual(["kokoro-voices"]);
    expect(fake.store).toEqual({});
  });

  it("returns 0 when the browser has no Cache Storage", async () => {
    expect(await clearVoiceCache(undefined, MODEL_REPO)).toBe(0);
  });

  it("returns 0 and does not throw when the storage throws on every call", async () => {
    const broken = {
      has: async () => {
        throw new Error("blocked");
      },
      open: async () => {
        throw new Error("blocked");
      },
      delete: async () => {
        throw new Error("blocked");
      },
    } as unknown as CacheStorage;
    await expect(clearVoiceCache(broken, MODEL_REPO)).resolves.toBe(0);
  });

  it("does not throw when deleting an entry fails, and leaves the voices cache in place", async () => {
    const fake = fakeCacheStorage({ "transformers-cache": [MODEL_ENTRY], "kokoro-voices": ["v.bin"] }, "delete");
    await expect(clearVoiceCache(fake.api, MODEL_REPO)).resolves.toBe(0);
    expect(fake.store["kokoro-voices"]).toEqual(["v.bin"]);
  });

  it("does not throw when checking for a cache fails", async () => {
    const fake = fakeCacheStorage({ "transformers-cache": [MODEL_ENTRY] }, "has");
    await expect(clearVoiceCache(fake.api, MODEL_REPO)).resolves.toBe(0);
    expect(fake.store["transformers-cache"]).toEqual([MODEL_ENTRY]);
  });
});
