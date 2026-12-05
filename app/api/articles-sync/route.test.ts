/**
 * @jest-environment node
 */

// TDD red: app/api/articles-sync/route.ts does not exist yet.
// The real @vercel/schedules package is used (not mocked); only the trigger is mocked.

import {
  CLOUD_EVENT_ID_HEADER,
  CLOUD_EVENT_SOURCE_HEADER,
  CLOUD_EVENT_SPEC_VERSION_HEADER,
  CLOUD_EVENT_TYPE_HEADER,
  SCHEDULE_CLOUD_EVENT_TYPE,
  SCHEDULE_EXPRESSION_HEADER,
  SCHEDULE_ID_HEADER,
  SCHEDULE_NAMESPACE_HEADER,
  SCHEDULE_NAME_HEADER,
  SCHEDULE_SCHEDULED_AT_HEADER,
  SCHEDULE_SOURCE_HEADER,
} from "@vercel/schedules";

jest.mock("@/lib/articles-sync-trigger", () => ({
  triggerArticlesSync: jest.fn(),
}));

import { triggerArticlesSync } from "@/lib/articles-sync-trigger";
import { POST } from "./route";

const mockTrigger = triggerArticlesSync as unknown as jest.Mock;

const URL_ = "https://x/api/articles-sync";

// Distinctive fake token so a leak into an error message is easy to spot.
const FAKE_TOKEN = "ghp_SECRET_schedule_test_token_987";

const SCHEDULE_HEADERS: Record<string, string> = {
  [CLOUD_EVENT_SPEC_VERSION_HEADER]: "1.0",
  [CLOUD_EVENT_TYPE_HEADER]: SCHEDULE_CLOUD_EVENT_TYPE,
  [CLOUD_EVENT_SOURCE_HEADER]: "/vercel/schedules/default/articles-sync",
  [CLOUD_EVENT_ID_HEADER]: "exec_test_123",
  [SCHEDULE_SCHEDULED_AT_HEADER]: "2026-12-05T00:17:00.000Z",
  [SCHEDULE_ID_HEADER]: "sched_test_123",
  [SCHEDULE_NAME_HEADER]: "articles-sync",
  [SCHEDULE_NAMESPACE_HEADER]: "default",
  [SCHEDULE_SOURCE_HEADER]: "static",
  [SCHEDULE_EXPRESSION_HEADER]: "17 8 * * *",
};

function validScheduleRequest(): Request {
  return new Request(URL_, { method: "POST", headers: { ...SCHEDULE_HEADERS } });
}

const ORIGINAL_TOKEN = process.env.GITHUB_DISPATCH_TOKEN;

beforeEach(() => {
  mockTrigger.mockReset();
});

afterEach(() => {
  if (ORIGINAL_TOKEN === undefined) delete process.env.GITHUB_DISPATCH_TOKEN;
  else process.env.GITHUB_DISPATCH_TOKEN = ORIGINAL_TOKEN;
});

describe("POST /api/articles-sync", () => {
  it("a plain POST is refused", async () => {
    const res = await POST(new Request(URL_, { method: "POST" }));

    expect(res.status).toBe(400);
    expect(mockTrigger).not.toHaveBeenCalled();
  });

  it("a request with partial schedule headers is refused", async () => {
    const req = new Request(URL_, {
      method: "POST",
      headers: {
        [CLOUD_EVENT_SPEC_VERSION_HEADER]: "1.0",
        [CLOUD_EVENT_TYPE_HEADER]: SCHEDULE_CLOUD_EVENT_TYPE,
      },
    });

    const res = await POST(req);

    expect(res.status).toBe(400);
    expect(mockTrigger).not.toHaveBeenCalled();
  });

  it("a request with the schedule headers reaches the trigger", async () => {
    // Documents that handleSchedule checks only the header shape, then runs the handler.
    mockTrigger.mockResolvedValue({ ok: true, status: 204, ms: 5 });

    const res = await POST(validScheduleRequest());

    expect(res.status).toBe(200);
    expect(mockTrigger).toHaveBeenCalledTimes(1);
  });

  it("a schedule run that fails throws without the token", async () => {
    process.env.GITHUB_DISPATCH_TOKEN = FAKE_TOKEN;
    mockTrigger.mockResolvedValue({
      ok: false,
      reason: "github_error",
      status: 401,
      ms: 5,
    });

    let caught: unknown;
    try {
      await POST(validScheduleRequest());
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain(
      "articles sync trigger failed: github_error",
    );
    expect((caught as Error).message).not.toContain(FAKE_TOKEN);
  });

  it("a schedule run with no token fails with no_token", async () => {
    delete process.env.GITHUB_DISPATCH_TOKEN;
    mockTrigger.mockResolvedValue({
      ok: false,
      reason: "no_token",
      status: null,
      ms: 1,
    });

    await expect(POST(validScheduleRequest())).rejects.toThrow("no_token");
  });
});
