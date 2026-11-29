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

/**
 * The longest piece of text the voice makes in one go, in characters (about ten seconds of speech). The model's
 * working memory grows with how much it says at once, and on an iPhone a long reply ran Safari out of memory (it
 * reloads the page): longer sentences are made in pieces and joined.
 */
export const MAX_PIECE_CHARS = 160;

/** Where a long sentence may be cut, best first: after a clause's punctuation, then before a dash. */
const CLAUSE_BREAK = /[,;:)](?=\s)/g;
const DASH_BREAK = /\s(?=[—–-]\s)/g;

/** The end of the last match of `pattern` in `text` that lands after `floor` and at or before `limit`, or -1. */
function lastBreak(text: string, pattern: RegExp, limit: number, floor: number): number {
  let at = -1;
  for (const m of text.matchAll(pattern)) {
    const end = (m.index ?? 0) + m[0].length;
    if (end > limit) break;
    if (end > floor) at = end;
  }
  return at;
}

/**
 * Cuts a sentence into pieces of at most `max` characters, so the voice never makes too much at once. A sentence
 * that fits comes back whole. A longer one is cut after its last comma, semicolon, colon or bracket that fits (a
 * natural pause), else before a dash, else at a space, else (one huge word) at `max`. A cut in the first third of
 * a piece waits for a better one. No piece is empty; together they say every word, in order.
 */
export function splitForVoice(text: string, max: number = MAX_PIECE_CHARS): string[] {
  const pieces: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const floor = Math.floor(max / 3);
    let cut = lastBreak(rest, CLAUSE_BREAK, max, floor);
    if (cut === -1) cut = lastBreak(rest, DASH_BREAK, max, floor);
    if (cut === -1) cut = rest.lastIndexOf(" ", max);
    if (cut <= 0) cut = max;
    pieces.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) pieces.push(rest);
  return pieces;
}
