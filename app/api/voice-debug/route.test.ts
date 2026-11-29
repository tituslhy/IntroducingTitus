/**
 * @jest-environment node
 */

import { POST } from "./route";
import type { NextRequest } from "next/server";

const URL = "http://localhost/api/voice-debug";

let ipCounter = 0;
/** A fresh visitor address, so no test shares a rate-limit bucket with another. */
function nextIp(): string {
  ipCounter++;
  return `198.51.${Math.floor(ipCounter / 256)}.${ipCounter % 256}`;
}

/** A beacon as the page sends it, with any fields overridden. */
const beaconBody = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ sid: "tab1", pid: "load2", seq: 3, t: 812, ev: "tts-audio", d: { i: 0, ms: 140, peak: 0.71 }, ...over });

/** A POST as the page sends it: a text body, sized by its bytes, from one visitor address. */
function beaconRequest(
  body: string,
  { ip = nextIp(), origin, contentLength = String(new TextEncoder().encode(body).byteLength) }: { ip?: string; origin?: string; contentLength?: string | null } = {}
): NextRequest {
  const headers: Record<string, string> = { "content-type": "text/plain", "x-forwarded-for": ip };
  if (contentLength !== null) headers["content-length"] = contentLength;
  if (origin) headers.origin = origin;
  return new Request(URL, { method: "POST", body, headers }) as unknown as NextRequest;
}

/** A body that streams in with no declared length, as a chunked upload does. */
function streamedBeacon(body: string, ip = nextIp()): NextRequest {
  return new Request(URL, {
    method: "POST",
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(body));
        controller.close();
      },
    }),
    duplex: "half",
    headers: { "content-type": "text/plain", "x-forwarded-for": ip },
  } as RequestInit) as unknown as NextRequest;
}

let log: jest.SpyInstance;

beforeEach(() => {
  log = jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
});

/** The lines the route wrote to the log, without the prefix. */
const loggedLines = () =>
  log.mock.calls.map((args) => String(args[0])).filter((line) => line.startsWith("[voice-debug] "));

describe("POST /api/voice-debug", () => {
  it("answers 204 with no body for a valid beacon", async () => {
    const res = await POST(beaconRequest(beaconBody()));
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
  });

  it("logs exactly one line, prefixed, holding the parsed beacon as JSON", async () => {
    await POST(beaconRequest(beaconBody()));
    expect(loggedLines()).toEqual([
      '[voice-debug] {"sid":"tab1","pid":"load2","seq":3,"t":812,"ev":"tts-audio","d":{"i":0,"ms":140,"peak":0.71}}',
    ]);
  });

  it("logs only the parsed beacon fields: no IP, no headers, no extra body fields", async () => {
    const ip = "203.0.113.77";
    await POST(
      beaconRequest(beaconBody({ text: "The reply text the visitor heard.", ua: "Mozilla/5.0 iPhone", ip: "203.0.113.77" }), {
        ip,
        origin: "http://localhost",
      })
    );
    const [line] = loggedLines();
    expect(line).not.toContain(ip);
    expect(line).not.toContain("203.0.113.77");
    expect(line).not.toContain("x-forwarded-for");
    expect(line).not.toContain("Mozilla");
    expect(line).not.toContain("The reply text");
    expect(line).not.toContain("origin");
    expect(JSON.parse(line.slice("[voice-debug] ".length))).toEqual({
      sid: "tab1",
      pid: "load2",
      seq: 3,
      t: 812,
      ev: "tts-audio",
      d: { i: 0, ms: 140, peak: 0.71 },
    });
  });

  it("logs the cleaned beacon, so a too-long string is cut before it is logged", async () => {
    await POST(beaconRequest(beaconBody({ d: { msg: "z".repeat(500) } })));
    const [line] = loggedLines();
    expect(JSON.parse(line.slice("[voice-debug] ".length)).d.msg).toHaveLength(240);
  });

  it("accepts a request from this site's own origin", async () => {
    const res = await POST(beaconRequest(beaconBody(), { origin: "http://localhost" }));
    expect(res.status).toBe(204);
  });

  it("accepts a request from the localhost dev origin", async () => {
    const res = await POST(beaconRequest(beaconBody(), { origin: "http://localhost:3000" }));
    expect(res.status).toBe(204);
  });

  describe("origin", () => {
    it("refuses a cross-site browser request with 403, and logs nothing", async () => {
      const res = await POST(beaconRequest(beaconBody(), { origin: "https://evil.example" }));
      expect(res.status).toBe(403);
      expect(loggedLines()).toEqual([]);
    });

    it("refuses a malformed origin with 403", async () => {
      const res = await POST(beaconRequest(beaconBody(), { origin: "not a url" }));
      expect(res.status).toBe(403);
      expect(loggedLines()).toEqual([]);
    });
  });

  describe("rate limit", () => {
    it("allows 240 beacons a minute from one address, and refuses the 241st with 429", async () => {
      const ip = nextIp();
      for (let i = 0; i < 240; i++) {
        expect((await POST(beaconRequest(beaconBody(), { ip }))).status).toBe(204);
      }
      const res = await POST(beaconRequest(beaconBody(), { ip }));
      expect(res.status).toBe(429);
      expect(loggedLines()).toHaveLength(240);
    });

    it("keeps a second address's budget separate from the first", async () => {
      const busy = nextIp();
      for (let i = 0; i < 240; i++) await POST(beaconRequest(beaconBody(), { ip: busy }));
      expect((await POST(beaconRequest(beaconBody(), { ip: busy }))).status).toBe(429);
      expect((await POST(beaconRequest(beaconBody(), { ip: nextIp() }))).status).toBe(204);
    });

    it("checks the rate before reading the body, so a flood never reaches the parser", async () => {
      const ip = nextIp();
      for (let i = 0; i < 240; i++) await POST(beaconRequest(beaconBody(), { ip }));
      const res = await POST(beaconRequest("x".repeat(5000), { ip }));
      expect(res.status).toBe(429);
    });
  });

  describe("size", () => {
    it("refuses a declared body over 4000 bytes with 413, and logs nothing", async () => {
      const res = await POST(beaconRequest(beaconBody(), { contentLength: "4001" }));
      expect(res.status).toBe(413);
      expect(loggedLines()).toEqual([]);
    });

    it("accepts a declared body of exactly 4000 bytes when it parses", async () => {
      // A beacon padded out to 4000 bytes with a long (but capped) string.
      const padded = beaconBody({ d: { msg: "p".repeat(240) } });
      const body = padded + " ".repeat(4000 - padded.length);
      expect(new TextEncoder().encode(body).byteLength).toBe(4000);
      const res = await POST(beaconRequest(body, { contentLength: "4000" }));
      expect(res.status).toBe(204);
    });

    it("refuses a streamed body over 4000 bytes with 413 even with no content-length", async () => {
      const res = await POST(streamedBeacon(beaconBody({ d: { msg: "q".repeat(4200) } })));
      expect(res.status).toBe(413);
      expect(loggedLines()).toEqual([]);
    });

    it("treats a content-length that is not a number as no declared length, and still reads the body", async () => {
      // Number("abc") is NaN, so the header check lets it through and the body length check decides.
      const res = await POST(beaconRequest(beaconBody(), { contentLength: "abc" }));
      expect(res.status).toBe(204);
    });
  });

  describe("beacon", () => {
    it("refuses a body that is not JSON with 400, and logs nothing", async () => {
      const res = await POST(beaconRequest("not json at all"));
      expect(res.status).toBe(400);
      expect(loggedLines()).toEqual([]);
    });

    it("refuses a beacon with a bad event name with 400", async () => {
      const res = await POST(beaconRequest(beaconBody({ ev: "Bad Event" })));
      expect(res.status).toBe(400);
      expect(loggedLines()).toEqual([]);
    });

    it("refuses a beacon with a nested value with 400", async () => {
      const res = await POST(beaconRequest(beaconBody({ d: { nested: { a: 1 } } })));
      expect(res.status).toBe(400);
    });

    it("refuses an empty body with 400", async () => {
      const res = await POST(beaconRequest("", { contentLength: "0" }));
      expect(res.status).toBe(400);
    });
  });
});
