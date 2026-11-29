import { parseDebugBeacon } from "@/lib/voice-reply/debug-beacon";

/** A valid beacon as the page sends it, with any fields overridden. */
const beacon = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ sid: "abc123", pid: "p0f9", seq: 4, t: 1250.4, ev: "tts-audio", d: { i: 0, ms: 812 }, ...over });

describe("parseDebugBeacon", () => {
  it("reads a well-formed beacon into its fields", () => {
    expect(parseDebugBeacon(beacon())).toEqual({
      sid: "abc123",
      pid: "p0f9",
      seq: 4,
      t: 1250,
      ev: "tts-audio",
      d: { i: 0, ms: 812 },
    });
  });

  it("rounds seq and t to whole numbers", () => {
    const out = parseDebugBeacon(beacon({ seq: 2.6, t: 99.5 }));
    expect(out).toMatchObject({ seq: 3, t: 100 });
  });

  it("gives an empty data bag when d is left out", () => {
    expect(parseDebugBeacon(beacon({ d: undefined }))).toMatchObject({ d: {} });
  });

  it("keeps numbers, booleans, nulls and strings as they are", () => {
    const out = parseDebugBeacon(beacon({ d: { n: 1.5, yes: true, no: false, nothing: null, word: "hello" } }));
    expect(out?.d).toEqual({ n: 1.5, yes: true, no: false, nothing: null, word: "hello" });
  });

  it("turns non-finite numbers into strings, so they still reach the log", () => {
    const raw = '{"sid":"a","pid":"b","seq":1,"t":1,"ev":"x","d":{"nan":"NaN","inf":"Infinity"}}';
    // JSON has no NaN or Infinity, so the page sends them as strings; a number that overflows parses to Infinity.
    const out = parseDebugBeacon('{"sid":"a","pid":"b","seq":1,"t":1,"ev":"x","d":{"big":1e999}}');
    expect(out?.d).toEqual({ big: "Infinity" });
    expect(parseDebugBeacon(raw)?.d).toEqual({ nan: "NaN", inf: "Infinity" });
  });

  it("cuts a string value to 240 characters", () => {
    const out = parseDebugBeacon(beacon({ d: { msg: "x".repeat(300) } }));
    expect(out?.d.msg).toBe("x".repeat(240));
  });

  it("accepts a string of exactly 240 characters unchanged", () => {
    const out = parseDebugBeacon(beacon({ d: { msg: "y".repeat(240) } }));
    expect(out?.d.msg).toHaveLength(240);
  });

  it("drops every top-level field it does not know, so nothing extra is logged", () => {
    const out = parseDebugBeacon(beacon({ ip: "203.0.113.9", text: "the reply", ua: "Safari" }));
    expect(out).not.toHaveProperty("ip");
    expect(out).not.toHaveProperty("text");
    expect(out).not.toHaveProperty("ua");
    expect(Object.keys(out!).sort()).toEqual(["d", "ev", "pid", "seq", "sid", "t"]);
  });

  it("refuses text that is not JSON", () => {
    expect(parseDebugBeacon("not json")).toBeNull();
    expect(parseDebugBeacon("")).toBeNull();
  });

  it("refuses a JSON value that is not an object: null, a number, a string, an array", () => {
    expect(parseDebugBeacon("null")).toBeNull();
    expect(parseDebugBeacon("42")).toBeNull();
    expect(parseDebugBeacon('"sid"')).toBeNull();
    expect(parseDebugBeacon("[]")).toBeNull();
  });

  describe("ids", () => {
    it("accepts lower-case letters and digits, up to 16 characters", () => {
      expect(parseDebugBeacon(beacon({ sid: "a".repeat(16), pid: "0".repeat(16) }))).not.toBeNull();
    });

    it("refuses an id longer than 16 characters", () => {
      expect(parseDebugBeacon(beacon({ sid: "a".repeat(17) }))).toBeNull();
      expect(parseDebugBeacon(beacon({ pid: "a".repeat(17) }))).toBeNull();
    });

    it("refuses an empty id", () => {
      expect(parseDebugBeacon(beacon({ sid: "" }))).toBeNull();
      expect(parseDebugBeacon(beacon({ pid: "" }))).toBeNull();
    });

    it("refuses upper case, punctuation and spaces in an id", () => {
      expect(parseDebugBeacon(beacon({ sid: "ABC" }))).toBeNull();
      expect(parseDebugBeacon(beacon({ pid: "a-b" }))).toBeNull();
      expect(parseDebugBeacon(beacon({ sid: "a b" }))).toBeNull();
    });

    it("refuses an id that is not a string", () => {
      expect(parseDebugBeacon(beacon({ sid: 123 }))).toBeNull();
      expect(parseDebugBeacon(beacon({ pid: null }))).toBeNull();
    });

    it("refuses a beacon with no sid or pid", () => {
      expect(parseDebugBeacon(beacon({ sid: undefined }))).toBeNull();
      expect(parseDebugBeacon(beacon({ pid: undefined }))).toBeNull();
    });
  });

  describe("event names", () => {
    it("accepts lower-case letters, digits and dashes, up to 40 characters", () => {
      expect(parseDebugBeacon(beacon({ ev: "w-piece" }))?.ev).toBe("w-piece");
      expect(parseDebugBeacon(beacon({ ev: "a".repeat(40) }))?.ev).toHaveLength(40);
    });

    it("refuses an event name over 40 characters", () => {
      expect(parseDebugBeacon(beacon({ ev: "a".repeat(41) }))).toBeNull();
    });

    it("refuses an empty, upper-case, underscored or spaced event name", () => {
      expect(parseDebugBeacon(beacon({ ev: "" }))).toBeNull();
      expect(parseDebugBeacon(beacon({ ev: "TTS" }))).toBeNull();
      expect(parseDebugBeacon(beacon({ ev: "tts_audio" }))).toBeNull();
      expect(parseDebugBeacon(beacon({ ev: "tts audio" }))).toBeNull();
    });

    it("refuses an event name that is not a string", () => {
      expect(parseDebugBeacon(beacon({ ev: 7 }))).toBeNull();
    });
  });

  describe("seq and t", () => {
    it("refuses a seq or t that is missing or not a number", () => {
      expect(parseDebugBeacon(beacon({ seq: undefined }))).toBeNull();
      expect(parseDebugBeacon(beacon({ seq: "4" }))).toBeNull();
      expect(parseDebugBeacon(beacon({ t: "1250" }))).toBeNull();
      expect(parseDebugBeacon(beacon({ t: null }))).toBeNull();
    });

    it("refuses a seq or t that is not finite", () => {
      expect(parseDebugBeacon('{"sid":"a","pid":"b","seq":1e999,"t":1,"ev":"x"}')).toBeNull();
      expect(parseDebugBeacon('{"sid":"a","pid":"b","seq":1,"t":-1e999,"ev":"x"}')).toBeNull();
    });
  });

  describe("the data bag d", () => {
    it("refuses a d that is not a flat object: an array, a string, or null", () => {
      expect(parseDebugBeacon(beacon({ d: [1, 2] }))).toBeNull();
      expect(parseDebugBeacon(beacon({ d: "words" }))).toBeNull();
      expect(parseDebugBeacon(beacon({ d: null }))).toBeNull();
    });

    it("refuses a value that is an object or an array (not flat)", () => {
      expect(parseDebugBeacon(beacon({ d: { nested: { a: 1 } } }))).toBeNull();
      expect(parseDebugBeacon(beacon({ d: { list: [1] } }))).toBeNull();
    });

    it("accepts exactly 24 keys and refuses 25", () => {
      const twentyFour = Object.fromEntries(Array.from({ length: 24 }, (_, i) => [`k${i}`, i]));
      const twentyFive = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`k${i}`, i]));
      expect(Object.keys(parseDebugBeacon(beacon({ d: twentyFour }))!.d)).toHaveLength(24);
      expect(parseDebugBeacon(beacon({ d: twentyFive }))).toBeNull();
    });

    it("refuses a key with a dash, a dot, a space, or longer than 24 characters", () => {
      expect(parseDebugBeacon(beacon({ d: { "a-b": 1 } }))).toBeNull();
      expect(parseDebugBeacon(beacon({ d: { "a.b": 1 } }))).toBeNull();
      expect(parseDebugBeacon(beacon({ d: { "a b": 1 } }))).toBeNull();
      expect(parseDebugBeacon(beacon({ d: { ["k".repeat(25)]: 1 } }))).toBeNull();
    });

    it("accepts a key of exactly 24 characters with underscores and digits", () => {
      const key = "my_key_9".padEnd(24, "x");
      expect(parseDebugBeacon(beacon({ d: { [key]: 1 } }))?.d).toHaveProperty([key], 1);
    });

    it("gives an empty bag, not an error, for an empty object", () => {
      expect(parseDebugBeacon(beacon({ d: {} }))?.d).toEqual({});
    });

    // Known bug (found while writing these tests, not fixed here): JSON.parse makes "__proto__" an ordinary key,
    // and `data["__proto__"] = null` in parseDebugBeacon sets the bag's prototype to null instead of storing it.
    // Harmless for the logged JSON, but the validator should drop the key. `it.failing` turns red once it is fixed.
    it.failing("does not let a __proto__ key change the data bag's prototype", () => {
      const out = parseDebugBeacon('{"sid":"a","pid":"b","seq":1,"t":1,"ev":"x","d":{"__proto__":null,"ok":1}}');
      expect(out).not.toBeNull();
      expect(Object.getPrototypeOf(out!.d)).toBe(Object.prototype);
    });

    it("keeps the other keys when a __proto__ key is sent", () => {
      const out = parseDebugBeacon('{"sid":"a","pid":"b","seq":1,"t":1,"ev":"x","d":{"__proto__":null,"ok":1}}');
      expect(JSON.stringify(out!.d)).toContain('"ok":1');
    });
  });
});
