/**
 * @jest-environment node
 */

import { DISPATCH_SOURCE, DISPATCH_URL, triggerArticlesSync } from "./articles-sync-trigger";

// Distinctive fake token so a leak into the log line is easy to spot.
const TOKEN = "ghp_SECRET_test_token_123";

const ORIGINAL_ENV = process.env.GITHUB_DISPATCH_TOKEN;

function setEnvToken(value: string | undefined) {
  if (value === undefined) delete process.env.GITHUB_DISPATCH_TOKEN;
  else process.env.GITHUB_DISPATCH_TOKEN = value;
}

// A fake fetch that answers with the given status. 204 must have a null body.
function fakeFetch(status: number) {
  return jest.fn(async (_url: unknown, _init?: unknown) =>
    status === 204 ? new Response(null, { status }) : new Response("{}", { status }),
  );
}

// A fake fetch that rejects with the given error.
function rejectingFetch(error: unknown) {
  return jest.fn(async (_url: unknown, _init?: unknown) => {
    throw error;
  });
}

// Reads the init object passed to the fake fetch's first call.
function initOf(fetchImpl: jest.Mock): RequestInit {
  const [, init] = fetchImpl.mock.calls[0] as [unknown, RequestInit];
  return init;
}

let logSpy: jest.SpyInstance;

beforeEach(() => {
  logSpy = jest.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
  if (ORIGINAL_ENV === undefined) delete process.env.GITHUB_DISPATCH_TOKEN;
  else process.env.GITHUB_DISPATCH_TOKEN = ORIGINAL_ENV;
});

describe("triggerArticlesSync", () => {
  it("dispatches main with the token and returns ok on 204", async () => {
    const fetchImpl = fakeFetch(204);

    const result = await triggerArticlesSync({ token: TOKEN, fetchImpl });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url] = fetchImpl.mock.calls[0] as [unknown, RequestInit];
    expect(url).toBe(DISPATCH_URL);

    const init = initOf(fetchImpl);
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ ref: "main", inputs: { source: DISPATCH_SOURCE } });

    const headers = new Headers(init.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(headers.get("accept")).toBe("application/vnd.github+json");
    expect(headers.get("x-github-api-version")).toBe("2022-11-28");
    expect(headers.get("user-agent")).toBeTruthy();

    expect(result).toMatchObject({ ok: true, status: 204 });
  });

  describe("no token", () => {
    it.each([
      ["undefined", undefined],
      ["an empty string", ""],
      ["whitespace only", "   "],
    ])("returns no_token and does not call fetch when the token is %s", async (_label, token) => {
      const saved = process.env.GITHUB_DISPATCH_TOKEN;
      delete process.env.GITHUB_DISPATCH_TOKEN;
      try {
        const fetchImpl = fakeFetch(204);

        const result = await triggerArticlesSync({ token, fetchImpl });

        expect(fetchImpl).not.toHaveBeenCalled();
        expect(result).toMatchObject({ ok: false, status: null, reason: "no_token" });
      } finally {
        if (saved === undefined) delete process.env.GITHUB_DISPATCH_TOKEN;
        else process.env.GITHUB_DISPATCH_TOKEN = saved;
      }
    });
  });

  describe("non-204 responses", () => {
    it.each([200, 401, 404, 422])(
      "returns github_error carrying the status %i",
      async (status) => {
        const fetchImpl = fakeFetch(status);

        const result = await triggerArticlesSync({ token: TOKEN, fetchImpl });

        expect(result).toMatchObject({ ok: false, status, reason: "github_error" });
      },
    );
  });

  describe("fetch rejects", () => {
    it.each([
      ["a TypeError", new TypeError("fetch failed")],
      ["a TimeoutError", new DOMException("The operation timed out.", "TimeoutError")],
      ["an AbortError", new DOMException("The operation was aborted.", "AbortError")],
    ])("returns network_error with status null for %s", async (_label, error) => {
      const fetchImpl = rejectingFetch(error);

      const result = await triggerArticlesSync({ token: TOKEN, fetchImpl });

      expect(result).toMatchObject({ ok: false, status: null, reason: "network_error" });
    });
  });

  it("passes an abort signal to fetch", async () => {
    const fetchImpl = fakeFetch(204);

    await triggerArticlesSync({ token: TOKEN, fetchImpl });

    expect(initOf(fetchImpl).signal).toBeInstanceOf(AbortSignal);
  });

  describe("logging", () => {
    type Scenario = {
      name: string;
      run: () => Promise<unknown>;
      ok: boolean;
      status: number | null;
      reason?: string;
    };

    const scenarios: Scenario[] = [
      {
        name: "ok",
        run: () => triggerArticlesSync({ token: TOKEN, fetchImpl: fakeFetch(204) }),
        ok: true,
        status: 204,
      },
      {
        name: "no_token",
        run: () => triggerArticlesSync({ token: "  ", fetchImpl: fakeFetch(204) }),
        ok: false,
        status: null,
        reason: "no_token",
      },
      {
        name: "github_error",
        run: () => triggerArticlesSync({ token: TOKEN, fetchImpl: fakeFetch(422) }),
        ok: false,
        status: 422,
        reason: "github_error",
      },
      {
        name: "network_error",
        run: () =>
          triggerArticlesSync({
            token: TOKEN,
            fetchImpl: rejectingFetch(new TypeError("fetch failed")),
          }),
        ok: false,
        status: null,
        reason: "network_error",
      },
    ];

    it.each(scenarios)(
      "logs exactly one JSON line for the $name outcome, without the token",
      async ({ run, ok, status, reason }) => {
        await run();

        expect(logSpy).toHaveBeenCalledTimes(1);
        const raw = logSpy.mock.calls[0][0] as string;
        expect(typeof raw).toBe("string");
        expect(raw).not.toContain(TOKEN);

        const parsed = JSON.parse(raw);
        expect(parsed.event).toBe("articles_sync_trigger");
        expect(parsed.ok).toBe(ok);
        expect(parsed.status).toBe(status);
        expect(typeof parsed.ms).toBe("number");
        if (ok) {
          expect(parsed).not.toHaveProperty("reason");
        } else {
          expect(parsed.reason).toBe(reason);
        }
      },
    );
  });

  it("takes ms from now(): 1000 then 1250 gives 250", async () => {
    const times = [1000, 1250];
    const now = jest.fn(() => times.shift() as number);

    const result = await triggerArticlesSync({
      token: TOKEN,
      fetchImpl: fakeFetch(204),
      now,
    });

    expect(result.ms).toBe(250);
  });

  it("defaults to process.env.GITHUB_DISPATCH_TOKEN when no token is passed", async () => {
    const envToken = "ghp_ENV_default_token_456";
    setEnvToken(envToken);
    const fetchImpl = fakeFetch(204);

    const result = await triggerArticlesSync({ fetchImpl });

    const headers = new Headers(initOf(fetchImpl).headers);
    expect(headers.get("authorization")).toBe(`Bearer ${envToken}`);
    expect(result).toMatchObject({ ok: true, status: 204 });
  });
});
