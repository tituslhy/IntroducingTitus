// The worker's small rules, kept apart from the model so they can be tested without a browser.

/** Bytes seen so far, by file name. */
export type FileProgress = Record<string, { loaded: number; total: number }>;

/**
 * Records one file's latest numbers and returns the sum across every file, so the page sees one
 * progress bar instead of one per file (model, tokenizer, config).
 */
export function sumProgress(
  files: FileProgress,
  file: string,
  loaded: number | undefined,
  total: number | undefined,
): { loaded: number; total: number } {
  // A file's numbers only ever go up (an event may arrive without them), and loaded never passes total.
  const before = files[file] ?? { loaded: 0, total: 0 };
  const newTotal = Math.max(before.total, total ?? 0);
  files[file] = { loaded: Math.min(Math.max(before.loaded, loaded ?? 0), newTotal), total: newTotal };
  let sumLoaded = 0;
  let sumTotal = 0;
  for (const f of Object.values(files)) {
    sumLoaded += f.loaded;
    sumTotal += f.total;
  }
  return { loaded: sumLoaded, total: sumTotal };
}

/** One of transformers' progress_callback events (only the fields used here). */
export interface LoadEvent {
  status: string;
  file?: string;
  loaded?: number;
  total?: number;
}

/**
 * The download's progress, counting the model file only. transformers fetches config.json and the tokenizer files
 * first and they finish at once: summed in, the very first fraction would be 1.0 and the bar would sit at 100% for
 * the whole 172 MB. Null for any event that isn't the model file's progress.
 */
export function modelProgress(files: FileProgress, p: LoadEvent): { loaded: number; total: number } | null {
  if (p.status !== "progress" || !p.file?.endsWith(".onnx")) return null;
  return sumProgress(files, p.file, p.loaded, p.total);
}

/** kokoro may split one of our sentences into several chunks: they are played as one clip, end to end. */
export function joinAudio(chunks: readonly Float32Array[]): Float32Array {
  if (chunks.length === 1) return chunks[0];
  const joined = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    joined.set(chunk, at);
    at += chunk.length;
  }
  return joined;
}

/** The queue without the sentences a `cancel` covers: ids at or below `upTo`. Order is kept. */
export function dropCancelled<T extends { id: number }>(queue: readonly T[], upTo: number): T[] {
  return queue.filter((job) => job.id > upTo);
}
