/**
 * @jest-environment node
 */

import { SECTION_BUDGET_CHARS } from "@/lib/search-config";
import type { FoundArticle, SearchOptions } from "@/lib/writing-search";
import type { CopilotTool } from "@/lib/copilot-tools";
import type { PickInput, PickedArticle, PickOptions } from "@/lib/section-pick";

// The Jev client must never be built on the spent-budget path: the constructor
// is the tripwire. Everything else in the SDK stays real (score, noul, ...).
jest.mock("@typesafe-ai/sdk", () => {
  const actual = jest.requireActual("@typesafe-ai/sdk");
  return { ...actual, TypeSafeClient: jest.fn() };
});

type Limits = typeof import("@/lib/a2a-limits");

// Module state (the limiters, the budget) lives at module scope, so every test
// gets a fresh copy of the module with the fake clock running.
let limits: Limits;
let sdk: { TypeSafeClient: jest.Mock };
let copilot: typeof import("@/lib/copilot-tools");

const START = new Date("2026-12-12T00:00:00Z").getTime();
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;

beforeEach(async () => {
  jest.useFakeTimers();
  jest.setSystemTime(START);
  jest.resetModules();
  limits = await import("@/lib/a2a-limits");
  sdk = (await import("@typesafe-ai/sdk")) as unknown as { TypeSafeClient: jest.Mock };
  copilot = await import("@/lib/copilot-tools");
  sdk.TypeSafeClient.mockClear();
});

afterEach(() => {
  jest.useRealTimers();
});

const later = (ms: number) => jest.advanceTimersByTime(ms);
const PASS = { limited: false, retryAfterSeconds: 0 };

// ---------------------------------------------------------------------------
// checkA2ALimit: per client name and per skill, minute limit first, then day
// ---------------------------------------------------------------------------

describe("checkA2ALimit: ask", () => {
  it("lets 10 asks through in a minute and limits the 11th", () => {
    for (let i = 0; i < 10; i++) {
      expect(limits.checkA2ALimit("titus", "ask")).toEqual(PASS);
    }
    const eleventh = limits.checkA2ALimit("titus", "ask");
    expect(eleventh.limited).toBe(true);
    expect(eleventh.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(eleventh.retryAfterSeconds).toBeLessThanOrEqual(60);
  });

  it("limits the 21st ask in a day, spaced 7 s apart so only the daily limit can fire", () => {
    // 7 s spacing keeps at most 9 asks in any 60 s window, under the minute cap of 10.
    for (let i = 0; i < 20; i++) {
      if (i > 0) later(7 * SECOND);
      expect(limits.checkA2ALimit("titus", "ask")).toEqual(PASS);
    }
    later(7 * SECOND);
    const twentyFirst = limits.checkA2ALimit("titus", "ask");
    expect(twentyFirst.limited).toBe(true);
    expect(twentyFirst.retryAfterSeconds).toBeGreaterThan(60);
  });

  it("a call limited by the minute limiter does not spend a daily slot", () => {
    // Ten asks in the first minute, then three more that the minute limit refuses.
    for (let i = 0; i < 10; i++) limits.checkA2ALimit("titus", "ask");
    for (let i = 0; i < 3; i++) {
      expect(limits.checkA2ALimit("titus", "ask").limited).toBe(true);
    }

    // A minute later the minute window is empty. If the refused calls had
    // spent daily slots, only 7 of these 10 would pass.
    later(61 * SECOND);
    for (let i = 0; i < 10; i++) {
      expect(limits.checkA2ALimit("titus", "ask")).toEqual(PASS);
    }

    // 20 daily asks are now spent (10 at t=0, 10 at t=61 s), so the 21st is
    // refused by the daily limiter, with a long wait.
    later(61 * SECOND);
    const twentyFirst = limits.checkA2ALimit("titus", "ask");
    expect(twentyFirst.limited).toBe(true);
    expect(twentyFirst.retryAfterSeconds).toBeGreaterThan(60);
    expect(twentyFirst.retryAfterSeconds).toBeLessThanOrEqual(DAY / SECOND);
  });
});

describe("checkA2ALimit: fit_brief", () => {
  it("lets 5 briefs through in ten minutes and limits the 6th", () => {
    for (let i = 0; i < 5; i++) {
      expect(limits.checkA2ALimit("titus", "fit_brief")).toEqual(PASS);
    }
    const sixth = limits.checkA2ALimit("titus", "fit_brief");
    expect(sixth.limited).toBe(true);
    expect(sixth.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(sixth.retryAfterSeconds).toBeLessThanOrEqual(10 * 60);
  });

  it("limits the 31st brief in a day, spaced 3 min apart so only the daily limit can fire", () => {
    // Every 3 minutes keeps at most 4 briefs in any 10-minute window, under the cap of 5.
    for (let i = 0; i < 30; i++) {
      if (i > 0) later(3 * MINUTE);
      expect(limits.checkA2ALimit("titus", "fit_brief")).toEqual(PASS);
    }
    later(3 * MINUTE);
    const thirtyFirst = limits.checkA2ALimit("titus", "fit_brief");
    expect(thirtyFirst.limited).toBe(true);
    expect(thirtyFirst.retryAfterSeconds).toBeGreaterThan(10 * 60);
  });
});

describe("checkA2ALimit: keying", () => {
  it("limits per client name: another name is unaffected", () => {
    for (let i = 0; i < 10; i++) limits.checkA2ALimit("alice", "ask");
    expect(limits.checkA2ALimit("alice", "ask").limited).toBe(true);
    expect(limits.checkA2ALimit("bob", "ask")).toEqual(PASS);
  });

  it("limits per skill: an exhausted ask leaves fit_brief open for the same name", () => {
    for (let i = 0; i < 10; i++) limits.checkA2ALimit("titus", "ask");
    expect(limits.checkA2ALimit("titus", "ask").limited).toBe(true);
    expect(limits.checkA2ALimit("titus", "fit_brief")).toEqual(PASS);
  });
});

// ---------------------------------------------------------------------------
// createJevBudget: sliding window of take() timestamps
// ---------------------------------------------------------------------------

describe("createJevBudget", () => {
  it("takes up to max units, then refuses until the window clears", () => {
    const budget = limits.createJevBudget(2, MINUTE);
    expect(budget.remaining()).toBe(2);
    expect(budget.take()).toBe(true);
    expect(budget.remaining()).toBe(1);
    expect(budget.take()).toBe(true);
    expect(budget.remaining()).toBe(0);
    expect(budget.take()).toBe(false);
    expect(budget.remaining()).toBe(0);

    later(MINUTE);
    expect(budget.take()).toBe(true);
    expect(budget.remaining()).toBe(1);
  });

  it("slides: an old unit frees up on its own schedule, not all at once", () => {
    const budget = limits.createJevBudget(2, MINUTE);
    expect(budget.take()).toBe(true); // t = 0
    later(30 * SECOND);
    expect(budget.take()).toBe(true); // t = 30 s
    later(15 * SECOND);
    expect(budget.take()).toBe(false); // t = 45 s: both units still in the window
    later(15 * SECOND);
    expect(budget.take()).toBe(true); // t = 60 s: the t = 0 unit has aged out
    expect(budget.remaining()).toBe(0);
  });
});

describe("A2A_JEV_BUDGET", () => {
  it("is a fresh budget of 300 units per 24 hours", () => {
    expect(limits.A2A_JEV_BUDGET.remaining()).toBe(300);
    later(DAY - SECOND);
    expect(limits.A2A_JEV_BUDGET.remaining()).toBe(300);
    later(SECOND);
    expect(limits.A2A_JEV_BUDGET.remaining()).toBe(300);
  });
});

// ---------------------------------------------------------------------------
// budgetedSearch: each call spends a unit. Spent means inner still runs, but
// with a Jev client that always fails, so the search falls back to its own
// "stage1_failed" path and never reaches the network.
// ---------------------------------------------------------------------------

const FOUND: FoundArticle = {
  slug: "some-article",
  title: "Some article",
  url: "https://medium.com/@tituslhy/some-article",
  publishedAt: "2026-01-01T00:00:00.000Z",
  body: "Body text.",
  outline: ["Intro"],
  relevance: 0.9,
  score: 2.5,
};

describe("budgetedSearch", () => {
  it("delegates to inner with the same query and options, returns its value, and spends one unit", async () => {
    const budget = limits.createJevBudget(1, DAY);
    const inner = jest.fn().mockResolvedValue([FOUND]);
    const search = limits.budgetedSearch(budget, inner);
    const options: SearchOptions = { signal: undefined };

    const result = await search("agent evals", options);

    expect(inner).toHaveBeenCalledTimes(1);
    expect(inner).toHaveBeenCalledWith("agent evals", options);
    expect(result).toEqual([FOUND]);
    expect(budget.remaining()).toBe(0);
  });

  it("with budget left, passes the ORIGINAL options object, with no client injected", async () => {
    const budget = limits.createJevBudget(1, DAY);
    const inner = jest.fn().mockResolvedValue([FOUND]);
    const search = limits.budgetedSearch(budget, inner);
    const options: SearchOptions = { signal: undefined };

    const result = await search("agent evals", options);

    expect(inner.mock.calls[0][1]).toBe(options);
    expect(inner.mock.calls[0][1]).not.toHaveProperty("client");
    expect(result).toEqual([FOUND]);
  });

  it("with a spent budget calls inner with the options spread plus a client whose systemOne rejects, and spends nothing more", async () => {
    const budget = limits.createJevBudget(1, DAY);
    const inner = jest.fn().mockResolvedValue([]);
    const search = limits.budgetedSearch(budget, inner);
    await search("first", {});
    expect(budget.remaining()).toBe(0);
    inner.mockClear();

    const onTrace = jest.fn();
    await search("second", { signal: undefined, onTrace });

    expect(inner).toHaveBeenCalledTimes(1);
    const [query, passed] = inner.mock.calls[0] as [string, SearchOptions];
    expect(query).toBe("second");
    expect(passed.onTrace).toBe(onTrace);
    expect(passed.client).toBeDefined();
    await expect(passed.client!.systemOne({} as never)).rejects.toThrow();
    expect(budget.remaining()).toBe(0);
    expect(sdk.TypeSafeClient).not.toHaveBeenCalled();

    // A third spent call: still one inner call per search, still nothing spent.
    await search("third", {});
    expect(inner).toHaveBeenCalledTimes(2);
    expect(budget.remaining()).toBe(0);
  });
});

describe("budgetedSearch inside search_writing", () => {
  it("with a spent budget and the real searchMyWriting: error 'search unavailable', no note, and no Jev client built", async () => {
    const budget = limits.createJevBudget(1, DAY);
    expect(budget.take()).toBe(true);
    const search = limits.budgetedSearch(budget); // inner defaults to the real searchMyWriting
    const tool = copilot.createCopilotTools({ search }).find((t) => t.definition.name === "search_writing") as
      | CopilotTool
      | undefined;
    if (!tool) throw new Error("search_writing is not registered");

    const result = await tool.run(
      { topics: ["guardrails"], more: false },
      { emit: jest.fn(), signal: new AbortController().signal }
    );

    expect(result).toEqual({ articles: [], error: "search unavailable" });
    expect(result).not.toHaveProperty("note");
    expect(sdk.TypeSafeClient).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// budgetedPick: with budget left, delegate; spent, fall back to in-order
// sections without Jev
// ---------------------------------------------------------------------------

const SECTION_TEXT = "word ".repeat(840); // 4,200 characters

// Intro, then three `## ` sections; the whole body is over the section budget.
const LONG_ARTICLE: PickInput = {
  slug: "long-article",
  body: [
    "An intro paragraph that sits before any heading.",
    "## Alpha",
    SECTION_TEXT,
    "## Beta",
    SECTION_TEXT,
    "## Gamma",
    SECTION_TEXT,
  ].join("\n\n"),
  outline: ["Alpha", "Beta", "Gamma"],
};

const PICKED: PickedArticle = {
  outline: ["Alpha"],
  sections: [{ heading: "Alpha", text: "picked" }],
  truncated: true,
};

describe("budgetedPick", () => {
  it("with budget left, delegates to inner with article, focus and options, and spends one unit", async () => {
    const budget = limits.createJevBudget(1, DAY);
    const inner = jest.fn().mockResolvedValue(PICKED);
    const pick = limits.budgetedPick(budget, inner);
    const options: PickOptions = { budget: SECTION_BUDGET_CHARS };

    const result = await pick(LONG_ARTICLE, "retrieval", options);

    expect(inner).toHaveBeenCalledTimes(1);
    expect(inner).toHaveBeenCalledWith(LONG_ARTICLE, "retrieval", options);
    expect(result).toBe(PICKED);
    expect(budget.remaining()).toBe(0);
  });

  it("with a spent budget never calls inner or builds a Jev client, and returns a PickedArticle in article order", async () => {
    const budget = limits.createJevBudget(1, DAY);
    const inner = jest.fn().mockResolvedValue(PICKED);
    const pick = limits.budgetedPick(budget, inner);

    await pick(LONG_ARTICLE, "retrieval", {});
    expect(inner).toHaveBeenCalledTimes(1);

    const result = await pick(LONG_ARTICLE, "retrieval", {});

    expect(inner).toHaveBeenCalledTimes(1);
    expect(sdk.TypeSafeClient).not.toHaveBeenCalled();

    // Fallback shape: the outline, the intro, then the first section in
    // article order, cut to the budget. Later sections don't fit.
    expect(result.outline).toEqual(["Alpha", "Beta", "Gamma"]);
    expect(result.truncated).toBe(true);
    expect(result.sections.map((s) => s.heading)).toEqual([null, expect.stringContaining("Alpha")]);
    const total = result.sections.reduce((sum, s) => sum + s.text.length, 0);
    expect(total).toBeLessThanOrEqual(SECTION_BUDGET_CHARS);
  });
});
