import { MAX_TOPICS } from "@/lib/search-config";

// ---------------------------------------------------------------------------
// The cursor `search_writing` hands back over MCP: the rest of one ranked
// search, so the caller can page on without asking Jev again. It holds only
// public article ids, the caller's own topics and the ranking numbers, so it
// needs no signature; it is still untrusted input when it comes back, and
// decodeCursor checks every part of it.
//
// Wire format: base64url of compact JSON
//   { "v": 1, "t": [topics], "r": [[id, topicIndex, relevance, score], ...] }
// The topics appear once; each row points at its topic by index.
//
// Pure and dependency-light on purpose: no corpus import (the caller injects
// `isArticle`), and nothing here logs. A cursor's contents carry the caller's
// search terms, so they must never reach a log line.
// ---------------------------------------------------------------------------

export type CursorEntry = { id: string; topic: string; relevance: number; score: number | null };

/** Most ranked articles one cursor carries; the rest of a longer ranking is dropped. */
export const MAX_CURSOR_ENTRIES = 30;
/** Same cap as Ask Titus's search_writing (lib/copilot-tools.ts MAX_QUERY_CHARS, which is not exported). */
export const MAX_TOPIC_CHARS = 300;

const VERSION = 1;
/** Stage-2 scores run 0 to 3: the corpus's RUBRIC has four rows (lib/writing-search.ts, not imported: it pulls in every article). */
const MAX_SCORE = 3;
/** Ids are 12-char Medium post ids or slugs; anything longer is junk. */
const MAX_ID_CHARS = 120;
/**
 * Longest cursor string decodeCursor will even look at. 3 topics x 300 chars of 4-byte
 * UTF-8 plus 30 rows is under 6 KB encoded; this leaves room and stays far below the
 * route's 16 KB body cap.
 */
const MAX_CURSOR_CHARS = 12_000;

const BASE64URL = /^[A-Za-z0-9_-]+$/;
const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** The cursor for the entries still to serve, or undefined when none remain. Extra entries past MAX_CURSOR_ENTRIES are dropped. */
export function encodeCursor(entries: CursorEntry[]): string | undefined {
  const kept = entries.slice(0, MAX_CURSOR_ENTRIES);
  if (kept.length === 0) return undefined;
  const topics: string[] = [];
  const rows = kept.map((e) => {
    let index = topics.indexOf(e.topic);
    if (index === -1) index = topics.push(e.topic) - 1;
    return [e.id, index, round3(e.relevance), e.score === null ? null : round3(e.score)];
  });
  return Buffer.from(JSON.stringify({ v: VERSION, t: topics, r: rows }), "utf8").toString("base64url");
}

const isNumberIn = (x: unknown, min: number, max: number): x is number =>
  typeof x === "number" && Number.isFinite(x) && x >= min && x <= max;

/** The topic list, or null unless it is 1 to MAX_TOPICS non-blank strings of at most MAX_TOPIC_CHARS. */
function readTopics(t: unknown): string[] | null {
  if (!Array.isArray(t) || t.length < 1 || t.length > MAX_TOPICS) return null;
  if (!t.every((x) => typeof x === "string" && x.trim().length > 0 && x.length <= MAX_TOPIC_CHARS)) return null;
  return t as string[];
}

/** One `[id, topicIndex, relevance, score]` row, or null when it is malformed in any way. */
function readRow(row: unknown, topics: string[]): { id: string; topic: string; relevance: number; score: number | null } | null {
  if (!Array.isArray(row) || row.length !== 4) return null;
  const [id, index, relevance, score] = row as unknown[];
  if (typeof id !== "string" || id.length === 0 || id.length > MAX_ID_CHARS) return null;
  if (!isNumberIn(index, 0, topics.length - 1) || !Number.isInteger(index)) return null;
  if (!isNumberIn(relevance, 0, 1)) return null;
  if (score !== null && !isNumberIn(score, 0, MAX_SCORE)) return null;
  return { id, topic: topics[index], relevance, score };
}

/**
 * The entries a cursor holds, in order, or null when it is malformed in any way (not base64url, not JSON,
 * wrong version or shape, too many rows or topics, an index out of range, a number out of range).
 * Rows whose id is no longer in the corpus (`isArticle` says no) are dropped, not an error: the corpus may
 * have been rebuilt since the cursor was made. All rows dropped → [].
 */
export function decodeCursor(cursor: string, isArticle: (id: string) => boolean): CursorEntry[] | null {
  // Buffer.from(x, "base64url") skips characters it doesn't know, so check the alphabet first.
  if (typeof cursor !== "string" || cursor.length === 0 || cursor.length > MAX_CURSOR_CHARS || !BASE64URL.test(cursor)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const { v, t, r } = parsed as { v?: unknown; t?: unknown; r?: unknown };
  const topics = readTopics(t);
  if (v !== VERSION || !topics || !Array.isArray(r) || r.length > MAX_CURSOR_ENTRIES) return null;

  const entries: CursorEntry[] = [];
  for (const raw of r) {
    const row = readRow(raw, topics);
    if (!row) return null;
    if (isArticle(row.id)) entries.push(row);
  }
  return entries;
}
