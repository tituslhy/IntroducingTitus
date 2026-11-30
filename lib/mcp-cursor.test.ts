/**
 * @jest-environment node
 */

import { decodeCursor, encodeCursor, MAX_CURSOR_ENTRIES, type CursorEntry } from "./mcp-cursor";

// Tests are written from the wire format in the module header, not from its internals.
// Hostile cursors are hand-built so the tests don't depend on encodeCursor.

const ok = () => true;
const ID = "aaaaaaaaaaaa";

/** base64url of a JSON value, the way a cursor is meant to look on the wire. */
const encodeJson = (value: unknown) => Buffer.from(JSON.stringify(value), "utf8").toString("base64url");

/** A well-formed cursor body: one topic, one row. Tests patch single fields of it. */
const VALID = { v: 1, t: ["alpha"], r: [[ID, 0, 0.5, 1]] };
const hostile = (patch: Record<string, unknown>) => encodeJson({ ...VALID, ...patch });
const hostileRow = (row: unknown) => hostile({ r: [row] });

/** Decoded JSON payload of a cursor produced by encodeCursor. */
const payloadOf = (cursor: string) => JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));

const entry = (id: string, topic: string, relevance: number, score: number | null): CursorEntry => ({
  id,
  topic,
  relevance,
  score,
});

// ---------------------------------------------------------------------------
// Round trip
// ---------------------------------------------------------------------------

describe("encodeCursor / decodeCursor round trip", () => {
  it("keeps order, topics, and ids", () => {
    const entries = [entry("aaaaaaaaaaaa", "agent memory", 0.9, 3), entry("bbbbbbbbbbbb", "agent memory", 0.7, 2)];
    const cursor = encodeCursor(entries)!;
    expect(decodeCursor(cursor, ok)).toEqual(entries);
  });

  it("rounds relevance and score to 3 decimal places", () => {
    const cursor = encodeCursor([entry(ID, "topic", 0.123456, 2.5)])!;
    expect(decodeCursor(cursor, ok)).toEqual([entry(ID, "topic", 0.123, 2.5)]);
  });

  it("keeps a null score as null", () => {
    const cursor = encodeCursor([entry(ID, "topic", 0.5, null)])!;
    const [decoded] = decodeCursor(cursor, ok)!;
    expect(decoded.score).toBeNull();
  });

  it("writes each distinct topic once in t, and points each row at it by index", () => {
    const cursor = encodeCursor([
      entry("aaaaaaaaaaaa", "alpha", 0.5, 1),
      entry("bbbbbbbbbbbb", "alpha", 0.4, 1),
      entry("cccccccccccc", "beta", 0.3, 1),
    ])!;
    const payload = payloadOf(cursor);
    expect(payload.v).toBe(1);
    expect(payload.t).toEqual(["alpha", "beta"]);
    expect(payload.r.map((row: unknown[]) => row[1])).toEqual([0, 0, 1]);
  });

  it("round-trips two topics interleaved, with each row back under its own topic", () => {
    const entries = [
      entry("aaaaaaaaaaaa", "alpha", 0.9, 3),
      entry("bbbbbbbbbbbb", "beta", 0.8, null),
      entry("cccccccccccc", "alpha", 0.7, 2),
      entry("dddddddddddd", "beta", 0.6, 1),
    ];
    const cursor = encodeCursor(entries)!;
    expect(decodeCursor(cursor, ok)).toEqual(entries);
    expect(payloadOf(cursor).t).toEqual(["alpha", "beta"]);
  });

  it("returns undefined for an empty array", () => {
    expect(encodeCursor([])).toBeUndefined();
  });

  it("keeps only the first 30 entries of a 31-entry list, in order", () => {
    const entries = Array.from({ length: MAX_CURSOR_ENTRIES + 1 }, (_, i) =>
      entry(`id${String(i).padStart(10, "0")}`, "topic", 0.5, 1)
    );
    const decoded = decodeCursor(encodeCursor(entries)!, ok)!;
    expect(decoded).toHaveLength(MAX_CURSOR_ENTRIES);
    expect(decoded.map((e) => e.id)).toEqual(entries.slice(0, MAX_CURSOR_ENTRIES).map((e) => e.id));
  });
});

// ---------------------------------------------------------------------------
// Malformed input: every case must return null and never throw
// ---------------------------------------------------------------------------

describe("decodeCursor rejects malformed input by returning null", () => {
  it("accepts the hand-built baseline, so the rejections below are about the patched field", () => {
    expect(decodeCursor(hostile({}), ok)).toEqual([entry(ID, "alpha", 0.5, 1)]);
  });

  it("rejects an empty string", () => {
    expect(decodeCursor("", ok)).toBeNull();
  });

  it.each([
    ["a dollar sign", "$"],
    ["a plus sign", "+"],
    ["a slash", "/"],
    ["one equals-sign of padding", "="],
    ["two equals-signs of padding", "=="],
  ])("rejects a valid cursor with %s appended", (_label, extra) => {
    expect(decodeCursor(hostile({}) + extra, ok)).toBeNull();
  });

  // Buffer.from(x, "base64url") silently skips unknown characters, so these prove the alphabet check runs first.
  it.each([
    ["an exclamation mark", "!"],
    ["a space", " "],
    ["a dot", "."],
    ["a plus sign", "+"],
    ["a slash", "/"],
    ["an equals sign", "="],
  ])("rejects a valid cursor with %s inserted in the middle", (_label, bad) => {
    const cursor = hostile({ r: Array.from({ length: 20 }, (_, i) => [ID, 0, 0.5, i % 4]) });
    const mid = Math.floor(cursor.length / 2);
    expect(decodeCursor(cursor.slice(0, mid) + bad + cursor.slice(mid), ok)).toBeNull();
  });

  it("rejects valid base64url that is not JSON", () => {
    expect(decodeCursor(Buffer.from("this is not json").toString("base64url"), ok)).toBeNull();
  });

  it.each([
    ["an array", []],
    ["a number", 5],
    ["null", null],
    ["a string", "hello"],
  ])("rejects a JSON payload that is %s", (_label, value) => {
    expect(decodeCursor(encodeJson(value), ok)).toBeNull();
  });

  it.each([
    ["v is missing", { t: ["alpha"], r: [[ID, 0, 0.5, 1]] }],
    ["v is 2", { ...VALID, v: 2 }],
    ["v is the string \"1\"", { ...VALID, v: "1" }],
  ])("rejects a cursor where %s", (_label, value) => {
    expect(decodeCursor(encodeJson(value), ok)).toBeNull();
  });

  it.each([
    ["t is a string", "alpha"],
    ["t is an object", { 0: "alpha" }],
    ["t is missing", undefined],
    ["t is an empty array", []],
    ["t has four topics", ["a", "b", "c", "d"]],
    ["t contains a number", ["alpha", 3]],
    ["t contains null", [null]],
    ["t contains an empty string", [""]],
    ["t contains a blank string", ["   "]],
    ["t contains a topic of 301 characters", ["a".repeat(301)]],
  ])("rejects a cursor where %s", (_label, t) => {
    expect(decodeCursor(hostile({ t }), ok)).toBeNull();
  });

  it.each([
    ["r is a string", "row"],
    ["r is an object", { 0: [ID, 0, 0.5, 1] }],
    ["r is null", null],
    ["r is missing", undefined],
  ])("rejects a cursor where %s", (_label, r) => {
    expect(decodeCursor(hostile({ r }), ok)).toBeNull();
  });

  it.each([
    ["a row with 3 items", [ID, 0, 0.5]],
    ["a row with 5 items", [ID, 0, 0.5, 1, 1]],
    ["a row that is not an array", { id: ID, index: 0, relevance: 0.5, score: 1 }],
  ])("rejects a row that is %s", (_label, row) => {
    expect(decodeCursor(hostileRow(row), ok)).toBeNull();
  });

  it.each([
    ["a number", 42],
    ["null", null],
    ["an empty string", ""],
  ])("rejects a row whose id is %s", (_label, id) => {
    expect(decodeCursor(hostileRow([id, 0, 0.5, 1]), ok)).toBeNull();
  });

  it.each([
    ["negative", -1],
    ["equal to t.length", 1],
    ["fractional", 0.5],
    ["fractional, above t.length", 1.5],
    ["a string", "0"],
    ["null", null],
  ])("rejects a topic index that is %s", (_label, index) => {
    expect(decodeCursor(hostileRow([ID, index, 0.5, 1]), ok)).toBeNull();
  });

  it.each([
    ["negative", -0.1],
    ["above 1", 1.1],
    ["a string", "0.5"],
    ["null", null],
  ])("rejects a relevance that is %s", (_label, relevance) => {
    expect(decodeCursor(hostileRow([ID, 0, relevance, 1]), ok)).toBeNull();
  });

  it.each([
    ["above the 0 to 3 range", 3.5],
    ["below the 0 to 3 range", -0.5],
    ["a string", "x"],
    ["99", 99],
    ["-1", -1],
  ])("rejects a score that is %s", (_label, score) => {
    expect(decodeCursor(hostileRow([ID, 0, 0.5, score]), ok)).toBeNull();
  });

  it("rejects a cursor with 31 rows", () => {
    const rows = Array.from({ length: MAX_CURSOR_ENTRIES + 1 }, () => [ID, 0, 0.5, 1]);
    expect(decodeCursor(hostile({ r: rows }), ok)).toBeNull();
  });

  it("accepts exactly 30 rows", () => {
    const rows = Array.from({ length: MAX_CURSOR_ENTRIES }, () => [ID, 0, 0.5, 1]);
    expect(decodeCursor(hostile({ r: rows }), ok)).toHaveLength(MAX_CURSOR_ENTRIES);
  });

  it("rejects a 1,000-row cursor", () => {
    const rows = Array.from({ length: 1000 }, (_, i) => [`id${i}`, 0, 0.5, 1]);
    expect(decodeCursor(hostile({ r: rows }), ok)).toBeNull();
  });

  it("rejects a cursor string longer than 12,000 characters", () => {
    expect(decodeCursor("A".repeat(12_001), ok)).toBeNull();
  });

  it("accepts a cursor of exactly 12,000 characters, and rejects one of 12,002", () => {
    // Pad the JSON with trailing spaces (JSON.parse ignores them) to hit an exact encoded length.
    // 9,000 bytes encode to 12,000 base64url characters; 9,001 bytes encode to 12,002.
    const base = JSON.stringify(VALID);
    const pad = (bytes: number) => Buffer.from(base + " ".repeat(bytes - base.length), "utf8").toString("base64url");

    const atLimit = pad(9_000);
    expect(atLimit).toHaveLength(12_000);
    expect(decodeCursor(atLimit, ok)).toEqual([entry(ID, "alpha", 0.5, 1)]);

    const overLimit = pad(9_001);
    expect(overLimit).toHaveLength(12_002);
    expect(decodeCursor(overLimit, ok)).toBeNull();
  });

  it("returns null, not a throw, for a non-string input", () => {
    expect(decodeCursor(undefined as unknown as string, ok)).toBeNull();
    expect(decodeCursor(42 as unknown as string, ok)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Corpus filter: unknown ids are dropped, not errors
// ---------------------------------------------------------------------------

describe("decodeCursor with the isArticle filter", () => {
  const ids = ["aaaaaaaaaaaa", "bbbbbbbbbbbb", "cccccccccccc"];

  it("drops an unknown middle id and keeps the other two, in order", () => {
    const cursor = hostile({
      t: ["alpha", "beta"],
      r: [
        [ids[0], 0, 0.9, 3],
        [ids[1], 1, 0.8, null],
        [ids[2], 0, 0.7, 2],
      ],
    });
    const known = new Set([ids[0], ids[2]]);
    expect(decodeCursor(cursor, (id) => known.has(id))).toEqual([
      entry(ids[0], "alpha", 0.9, 3),
      entry(ids[2], "alpha", 0.7, 2),
    ]);
  });

  it("returns an empty array, not null, when every id is unknown", () => {
    const cursor = hostile({ r: [[ids[0], 0, 0.5, 1], [ids[1], 0, 0.5, 1]] });
    expect(decodeCursor(cursor, () => false)).toEqual([]);
  });

  it("calls isArticle only for rows that pass shape validation", () => {
    // Row 1 is a well-formed id; row 2 has the wrong length, so the cursor must be null
    // and the id check must never have run for row 2.
    const isArticle = jest.fn(ok);
    const cursor = hostile({ r: [[ids[0], 0, 0.5, 1], [ids[1], 0, 0.5]] });
    expect(decodeCursor(cursor, isArticle)).toBeNull();
    expect(isArticle).toHaveBeenCalledTimes(1);
    expect(isArticle).toHaveBeenCalledWith(ids[0]);
  });

  it("returns null when a later row is malformed, even though the earlier ids are fine", () => {
    const cursor = hostile({ r: [[ids[0], 0, 0.5, 1], [ids[1], 9, 0.5, 1]] });
    expect(decodeCursor(cursor, ok)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Topic length boundary
// ---------------------------------------------------------------------------

describe("topic length", () => {
  it("round-trips a topic of exactly 300 characters", () => {
    const topic = "a".repeat(300);
    expect(decodeCursor(hostile({ t: [topic] }), ok)).toEqual([entry(ID, topic, 0.5, 1)]);
  });

  it("rejects a topic of 301 characters", () => {
    expect(decodeCursor(hostile({ t: ["a".repeat(301)] }), ok)).toBeNull();
  });

  it("round-trips a topic of 300 UTF-16 units made of 4-byte characters", () => {
    // Each 𝒳 is a surrogate pair (2 UTF-16 units, 4 UTF-8 bytes), so 150 of them is 300 units.
    const topic = "𝒳".repeat(150);
    expect(topic).toHaveLength(300);
    const cursor = encodeCursor([entry(ID, topic, 0.5, 1)])!;
    expect(decodeCursor(cursor, ok)).toEqual([entry(ID, topic, 0.5, 1)]);
  });
});

// ---------------------------------------------------------------------------
// Size: a full cursor stays well under the 12,000-character read limit
// ---------------------------------------------------------------------------

describe("cursor size", () => {
  it("encodes three 300-character topics and 30 entries to under 8 KB", () => {
    const topics = ["a".repeat(300), "b".repeat(300), "c".repeat(300)];
    const entries = Array.from({ length: MAX_CURSOR_ENTRIES }, (_, i) =>
      entry(`id${String(i).padStart(10, "0")}`, topics[i % 3], 0.123456, 2.5)
    );
    const cursor = encodeCursor(entries)!;
    expect(cursor.length).toBeLessThan(8192);
    expect(decodeCursor(cursor, ok)).toEqual(
      entries.map((e) => ({ ...e, relevance: 0.123 }))
    );
  });

  it("encodes three 300-unit emoji topics and 30 entries to under 8 KB, and round-trips them", () => {
    const topics = ["𝒳".repeat(150), "𝒴".repeat(150), "𝒵".repeat(150)];
    const entries = Array.from({ length: MAX_CURSOR_ENTRIES }, (_, i) =>
      entry(`id${String(i).padStart(10, "0")}`, topics[i % 3], 1, 3)
    );
    const cursor = encodeCursor(entries)!;
    expect(cursor.length).toBeLessThan(8192);
    expect(decodeCursor(cursor, ok)).toEqual(entries);
  });
});
