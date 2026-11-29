/**
 * Where a reply may be spoken, and when to ask before downloading the voice. Small pure
 * functions that take the browser's objects as parameters, so the hook that uses them passes
 * `navigator` and `caches` and tests pass fakes.
 */

/** The cache transformers.js keeps downloaded model files in. */
const CACHE_NAME = "transformers-cache";
/** transformers.js's index of file hashes, and kokoro-js's cache of voice files (only ever the voice's). */
const HASH_CACHE_NAME = "experimental_transformers-hash-cache";
const VOICES_CACHE_NAME = "kokoro-voices";

/**
 * Deletes the voice's downloaded files from this site's browser caches: the model, tokenizer and config (any entry
 * whose address names `modelRepo`), and kokoro-js's voice files. Phones and tablets never speak, so one that
 * downloaded the voice before that rule is given its space back, and "Nothing is stored in your browser" is true
 * there. Other cached files are left alone. Returns how many entries went; storage that is missing or throws (a
 * private window, blocked storage) just means nothing to clear.
 */
export async function clearVoiceCache(cachesApi: CacheStorage | undefined, modelRepo: string): Promise<number> {
  if (!cachesApi) return 0;
  let cleared = 0;
  try {
    for (const name of [CACHE_NAME, HASH_CACHE_NAME]) {
      if (!(await cachesApi.has(name))) continue;
      const cache = await cachesApi.open(name);
      for (const request of await cache.keys()) {
        if (request.url.includes(modelRepo) && (await cache.delete(request))) cleared += 1;
      }
    }
    if (await cachesApi.delete(VOICES_CACHE_NAME)) cleared += 1;
  } catch {
    // Storage blocked or gone: nothing more to clear.
  }
  return cleared;
}

/**
 * True only when WebGPU is there and gives us an adapter. The voice runs on WebGPU, so without
 * one the reply stays silent rather than falling back to something slow. Any failure counts as no.
 */
export async function canSpeak(nav: {
  gpu?: { requestAdapter(): Promise<unknown | null> };
}): Promise<boolean> {
  if (!nav.gpu) return false;
  try {
    return (await nav.gpu.requestAdapter()) != null;
  } catch {
    return false;
  }
}

/**
 * Whether the voice model is already downloaded, so a returning visitor is not asked again.
 * Takes the model file's URL because that is the key transformers.js stores it under. A private
 * window or blocked storage can make Cache Storage throw; that just means "not downloaded".
 */
export async function isVoiceCached(
  cachesApi: CacheStorage | undefined,
  modelUrl: string,
): Promise<boolean> {
  if (!cachesApi) return false;
  try {
    const cache = await cachesApi.open(CACHE_NAME);
    return (await cache.match(modelUrl)) !== undefined;
  } catch {
    return false;
  }
}

/**
 * Whether to ask before downloading the 172 MB voice: on touch screens and on mobile data or
 * data-saver, where it could cost the visitor real money. Never once it is downloaded. When the
 * browser says nothing about the connection (Safari, Firefox), a mouse is taken to mean a desktop.
 */
export function needsDownloadOffer(env: {
  coarsePointer: boolean;
  connection?: { type?: string; saveData?: boolean };
  cached: boolean;
}): boolean {
  if (env.cached) return false;
  return env.coarsePointer || env.connection?.type === "cellular" || env.connection?.saveData === true;
}
