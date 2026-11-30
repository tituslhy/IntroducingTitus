/**
 * @jest-environment node
 */

import { readFileSync } from "fs";
import path from "path";
import themesFile from "@/content/article-themes.json";
import { ARTICLES, type Article } from "./articles";
import { splitSections } from "./article-sections";
import { mediumPostId } from "./citation-ledger";
import { encodeCursor, MAX_CURSOR_ENTRIES } from "./mcp-cursor";
import {
  BAD_CURSOR,
  NO_MORE,
  NOTHING_FOUND,
  SEARCH_UNAVAILABLE,
  UNKNOWN_ARTICLE,
  browseWriting,
  nextWritingPage,
  parseTopics,
  readArticle,
  searchWritingPage,
  type SearchDeps,
} from "./mcp-writing";
import type {
  FoundArticle,
  SearchFallback,
  SearchOptions,
  SearchTrace,
} from "./writing-search";
import { renderWritingTree, type Themes } from "./writing-tree";

// Written from the spec in the module header and doc comments, not from its internals.
// Every test that reads or pages passes the fake catalog explicitly (the default is the real corpus).

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const medium = (slug: string, id: string) =>
  `https://medium.com/@tituslhy/${slug}-${id}`;

function makeArticle(
  over: Pick<Article, "slug" | "title" | "url" | "publishedAt" | "body"> &
    Partial<Article>,
): Article {
  return {
    summary: `Summary of ${over.title}.`,
    keywords: ["alpha", "beta", "gamma"],
    outline: over.body
      .split("\n")
      .filter((l) => l.startsWith("## "))
      .map((l) => l.slice(3)),
    intro: over.body.slice(0, 200),
    words: over.body.split(/\s+/).length,
    ...over,
  };
}

const POST_BODY = (n: number) =>
  `Opening for post ${n}.\n\n## Background\nBackground text.\n\n## Details\nDetail text.`;

// Search-side articles: post 1..6 have Medium post ids; "draft-notes" has none (slug fallback id).
const post = (n: number, over: Partial<Article> = {}) =>
  makeArticle({
    slug: `post-${n}`,
    title: `Post ${n}`,
    url: medium(`post-${n}`, `${String(n).padStart(12, "0")}`),
    publishedAt: `2025-0${n}-01T10:00:00.000Z`,
    body: POST_BODY(n),
    ...over,
  });

const POST = {
  1: post(1),
  2: post(2, {
    coAuthors: ["Jane Doe"],
    sectionNotes: { Details: "What the details cover." },
  }),
  3: post(3),
  4: post(4),
  5: post(5),
  6: post(6),
};

const DRAFT_NOTES = makeArticle({
  slug: "draft-notes",
  title: "Draft Notes",
  url: "https://medium.com/@tituslhy/draft-notes",
  publishedAt: "2025-07-01T10:00:00.000Z",
  body: POST_BODY(7),
});

// Read-side articles with known section layouts.
const GUIDE = makeArticle({
  slug: "guide",
  title: "Guide",
  url: medium("guide", "a1b2c3d4e5f6"),
  publishedAt: "2024-02-02T10:00:00.000Z",
  body: "Opening paragraph.\n\n## Getting started\nInstall the thing.\n\n## Setup\nFirst setup text.\n\n## Setup\nSecond setup text.",
});

const SUFFIXED = makeArticle({
  slug: "suffixed",
  title: "Suffixed",
  url: medium("suffixed", "b1b2c3d4e5f6"),
  publishedAt: "2024-03-03T10:00:00.000Z",
  body: "Intro.\n\n## Getting started (2)\nBody of getting started.",
});

const pad2 = (n: number) => String(n).padStart(2, "0");
const MANY_SECTIONS = makeArticle({
  slug: "many",
  title: "Many",
  url: medium("many", "c1c2c3d4e5f6"),
  publishedAt: "2024-04-04T10:00:00.000Z",
  body: `Intro line.\n\n${Array.from({ length: 25 }, (_, i) => `## Topic ${pad2(i + 1)}\nText ${i + 1}.`).join("\n\n")}`,
});

const CATALOG: Article[] = [
  POST[1],
  POST[2],
  POST[3],
  POST[4],
  POST[5],
  POST[6],
  DRAFT_NOTES,
  GUIDE,
  SUFFIXED,
  MANY_SECTIONS,
];

// Never in CATALOG: a search hit whose article is gone from the corpus.
const GHOST = makeArticle({
  slug: "ghost",
  title: "Ghost",
  url: medium("ghost", "ffffffffffff"),
  publishedAt: "2023-01-01T10:00:00.000Z",
  body: "Gone.",
});

const ALPHA = "alpha topic";
const BETA = "beta topic";

/** A FoundArticle as Jev's search would return it, built from a catalog entry. */
function foundOf(
  a: Article,
  relevance: number,
  score: number | null = 2,
): FoundArticle {
  return {
    slug: a.slug,
    title: a.title,
    url: a.url,
    publishedAt: a.publishedAt,
    ...(a.coAuthors?.length && { coAuthors: a.coAuthors }),
    body: a.body,
    outline: a.outline,
    ...(a.sectionNotes && { sectionNotes: a.sectionNotes }),
    relevance,
    score,
  };
}

/** A complete SearchTrace; `fallback` is the only field the module reads. */
function traceWith(fallback: SearchFallback): SearchTrace {
  return {
    startedAt: 0,
    catalogSize: CATALOG.length,
    model: "jev-test",
    shortlist: [],
    nearMisses: [],
    ranked: [],
    stage1Ms: 1,
    stage2Ms: null,
    totalMs: 2,
    fallback,
    errors: fallback === "stage1_failed" ? ["TimeoutError"] : [],
  };
}

type SearchStub = jest.Mock<Promise<FoundArticle[]>, [string, SearchOptions?]>;

/** Injected search: returns the given hits per topic and reports a trace for each call. */
function stubSearch(
  byTopic: Record<string, FoundArticle[]>,
  fallbacks: Record<string, SearchFallback> = {},
): SearchStub {
  return jest.fn(async (topic: string, options?: SearchOptions) => {
    options?.onTrace?.(traceWith(fallbacks[topic] ?? "none"));
    return byTopic[topic] ?? [];
  });
}

/** base64url of a JSON value, the way a cursor is meant to look on the wire. */
const encodeJson = (value: unknown) =>
  Buffer.from(JSON.stringify(value), "utf8").toString("base64url");

// Seven merged results: alpha finds post1..post4, beta finds post5, post6, draft-notes.
// Round-robin order: post1, post5, post2, post6, post3, draft-notes, post4.
const SEVEN_BY_TOPIC = {
  [ALPHA]: [
    foundOf(POST[1], 0.923456, 2.5),
    foundOf(POST[2], 0.8, 2),
    foundOf(POST[3], 0.7, null),
    foundOf(POST[4], 0.6, 0),
  ],
  [BETA]: [
    foundOf(POST[5], 0.95, 3),
    foundOf(POST[6], 0.123456, 2.34567),
    foundOf(DRAFT_NOTES, 0.55, 1),
  ],
};
const ID = {
  p1: "000000000001",
  p2: "000000000002",
  p3: "000000000003",
  p4: "000000000004",
  p5: "000000000005",
  p6: "000000000006",
  draft: "draft-notes",
};

// ---------------------------------------------------------------------------
// parseTopics
// ---------------------------------------------------------------------------

describe("parseTopics", () => {
  it("trims each topic", () => {
    expect(parseTopics([" alpha ", "beta\n"])).toEqual(["alpha", "beta"]);
  });

  it("drops blank topics", () => {
    expect(parseTopics(["alpha", "   ", "", "beta"])).toEqual([
      "alpha",
      "beta",
    ]);
  });

  it("dedupes case-insensitively, keeping the first spelling", () => {
    expect(
      parseTopics(["Agent Memory", "agent memory", "AGENT MEMORY", "RAG"]),
    ).toEqual(["Agent Memory", "RAG"]);
  });

  it("caps each topic at 300 characters, after trimming", () => {
    expect(parseTopics(["x".repeat(400)])).toEqual(["x".repeat(300)]);
    expect(parseTopics(["  " + "y".repeat(400)])).toEqual(["y".repeat(300)]);
  });

  it("returns null when no topic is left", () => {
    expect(parseTopics([])).toBeNull();
    expect(parseTopics(["", "   "])).toBeNull();
  });

  it("returns null when more than 3 topics are left", () => {
    expect(parseTopics(["a", "b", "c", "d"])).toBeNull();
  });

  it("accepts exactly 3 topics", () => {
    expect(parseTopics(["a", "b", "c"])).toEqual(["a", "b", "c"]);
  });

  it("counts topics after dedupe, so duplicates don't push a list over 3", () => {
    expect(parseTopics(["a", "A", "b", "c"])).toEqual(["a", "b", "c"]);
  });

  it("returns null for anything that isn't an array", () => {
    expect(parseTopics("alpha" as unknown as string[])).toBeNull();
    expect(parseTopics(null as unknown as string[])).toBeNull();
    expect(parseTopics(undefined as unknown as string[])).toBeNull();
    expect(parseTopics({ 0: "a" } as unknown as string[])).toBeNull();
  });

  it("returns null when any entry is not a string", () => {
    expect(parseTopics(["alpha", 3] as unknown as string[])).toBeNull();
    expect(parseTopics([null] as unknown as string[])).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// searchWritingPage / nextWritingPage
// ---------------------------------------------------------------------------

describe("searchWritingPage and nextWritingPage paging", () => {
  it("returns 3 cards, then 3, then the last 1, with cursors only while results remain", async () => {
    {
      const stub = stubSearch(SEVEN_BY_TOPIC);
      const deps: SearchDeps = { search: stub, catalog: CATALOG };

      const first = await searchWritingPage([ALPHA, BETA], deps);
      expect(first).toMatchObject({ remaining: 4 });
      if ("error" in first) throw new Error("unexpected error");
      expect(first.articles.map((c) => c.id)).toEqual([ID.p1, ID.p5, ID.p2]);
      expect(typeof first.cursor).toBe("string");
      expect(stub).toHaveBeenCalledTimes(2);

      const second = nextWritingPage(first.cursor!, { catalog: CATALOG });
      expect(second).not.toHaveProperty("error");
      if ("error" in second) throw new Error("unexpected error");
      expect(second.articles.map((c) => c.id)).toEqual([
        ID.p6,
        ID.p3,
        ID.draft,
      ]);
      expect(second.remaining).toBe(1);
      expect(typeof second.cursor).toBe("string");

      const third = nextWritingPage(second.cursor!, { catalog: CATALOG });
      expect(third).not.toHaveProperty("error");
      if ("error" in third) throw new Error("unexpected error");
      expect(third.articles.map((c) => c.id)).toEqual([ID.p4]);
      expect(third.remaining).toBe(0);
      expect(third).not.toHaveProperty("cursor");
      expect(third).not.toHaveProperty("note");

      // Paging never asks Jev again.
      expect(stub).toHaveBeenCalledTimes(2);
    }
  });

  it("keeps relevance (rounded to 3 dp), score and topic on pages after the first", async () => {
    const stub = stubSearch(SEVEN_BY_TOPIC);
    const first = await searchWritingPage([ALPHA, BETA], {
      search: stub,
      catalog: CATALOG,
    });
    if ("error" in first) throw new Error("unexpected error");
    const second = nextWritingPage(first.cursor!, { catalog: CATALOG });
    if ("error" in second) throw new Error("unexpected error");

    const post6Card = second.articles.find((c) => c.id === ID.p6)!;
    expect(post6Card.relevance).toBe(0.123);
    expect(post6Card.score).toBe(2.346);
    expect(post6Card.topic).toBe(BETA);

    const post3Card = second.articles.find((c) => c.id === ID.p3)!;
    expect(post3Card.score).toBeNull();
    expect(post3Card.topic).toBe(ALPHA);

    const draftCard = second.articles.find((c) => c.id === ID.draft)!;
    expect(draftCard.relevance).toBe(0.55);
    expect(draftCard.score).toBe(1);
    expect(draftCard.topic).toBe(BETA);

    const third = nextWritingPage(second.cursor!, { catalog: CATALOG });
    if ("error" in third) throw new Error("unexpected error");
    expect(third.articles[0]).toMatchObject({
      id: ID.p4,
      relevance: 0.6,
      score: 0,
      topic: ALPHA,
    });
  });

  it("lists an article found by two topics once, under the first topic that found it", async () => {
    const stub = stubSearch({
      [ALPHA]: [foundOf(POST[1], 0.9, 3)],
      [BETA]: [foundOf(POST[1], 0.8, 2), foundOf(POST[5], 0.7, 1)],
    });
    const page = await searchWritingPage([ALPHA, BETA], {
      search: stub,
      catalog: CATALOG,
    });
    if ("error" in page) throw new Error("unexpected error");
    expect(page.articles.map((c) => c.id)).toEqual([ID.p1, ID.p5]);
    expect(page.articles[0].topic).toBe(ALPHA);
    expect(page.articles[1].topic).toBe(BETA);
    expect(page).toStrictEqual({ articles: expect.any(Array), remaining: 0 });
  });

  it("skips a found article that is not in the injected catalog, without crashing", async () => {
    const stub = stubSearch({
      [ALPHA]: [foundOf(GHOST, 0.9, 3), foundOf(POST[1], 0.8, 2)],
      [BETA]: [foundOf(POST[5], 0.7, 1)],
    });
    const page = await searchWritingPage([ALPHA, BETA], {
      search: stub,
      catalog: CATALOG,
    });
    if ("error" in page) throw new Error("unexpected error");
    expect(page.articles.map((c) => c.id)).toEqual([ID.p5, ID.p1]);
    expect(page.remaining).toBe(0);
    expect(page).not.toHaveProperty("cursor");
  });

  it("forwards the signal and the catalog to each topic's search, and calls onTrace for each trace", async () => {
    const controller = new AbortController();
    const stub = stubSearch({
      [ALPHA]: [foundOf(POST[1], 0.9, 3)],
      [BETA]: [foundOf(POST[5], 0.7, 1)],
    });
    const onTrace = jest.fn();
    await searchWritingPage([ALPHA, BETA], {
      search: stub,
      catalog: CATALOG,
      signal: controller.signal,
      onTrace,
    });

    expect(stub).toHaveBeenCalledWith(
      ALPHA,
      expect.objectContaining({ signal: controller.signal, catalog: CATALOG }),
    );
    expect(stub).toHaveBeenCalledWith(
      BETA,
      expect.objectContaining({ signal: controller.signal, catalog: CATALOG }),
    );
    expect(onTrace).toHaveBeenCalledTimes(2);
    expect(onTrace).toHaveBeenCalledWith(
      expect.objectContaining({ fallback: "none" }),
    );
  });
});

describe("searchWritingPage cards", () => {
  it("carries id, title, url, published, summary, keywords, outline, sections, topic, relevance and score, and no body", async () => {
    const stub = stubSearch({ [ALPHA]: [foundOf(POST[1], 0.9234, 2.5)] });
    const page = await searchWritingPage([ALPHA], {
      search: stub,
      catalog: CATALOG,
    });
    if ("error" in page) throw new Error("unexpected error");
    const [card] = page.articles;
    const a = POST[1];

    expect(card).toStrictEqual({
      id: ID.p1,
      title: a.title,
      url: a.url,
      published: "2025-01-01",
      summary: a.summary,
      keywords: a.keywords,
      outline: a.outline,
      sections: expect.any(Array),
      topic: ALPHA,
      relevance: 0.923,
      score: 2.5,
    });
    expect(card).not.toHaveProperty("body");
    expect(card).not.toHaveProperty("coAuthors");
    expect(card).not.toHaveProperty("sectionNotes");
  });

  it("gives sections whose keys equal splitSections(body) keys", async () => {
    const stub = stubSearch({ [ALPHA]: [foundOf(POST[1], 0.9, 2)] });
    const page = await searchWritingPage([ALPHA], {
      search: stub,
      catalog: CATALOG,
    });
    if ("error" in page) throw new Error("unexpected error");
    expect(page.articles[0].sections.map((s) => s.key)).toEqual(
      splitSections(POST[1].body).map((s) => s.key),
    );
    expect(page.articles[0].sections.map((s) => s.key)).toEqual([
      "(intro)",
      "Background",
      "Details",
    ]);
  });

  it("includes coAuthors and sectionNotes only when the article has them", async () => {
    const stub = stubSearch({ [ALPHA]: [foundOf(POST[2], 0.9, 2)] });
    const page = await searchWritingPage([ALPHA], {
      search: stub,
      catalog: CATALOG,
    });
    if ("error" in page) throw new Error("unexpected error");
    expect(page.articles[0].coAuthors).toEqual(["Jane Doe"]);
    expect(page.articles[0].sectionNotes).toEqual({
      Details: "What the details cover.",
    });
  });

  it("uses the slug as the id for an article without a Medium post id", async () => {
    const stub = stubSearch({ [ALPHA]: [foundOf(DRAFT_NOTES, 0.9, 2)] });
    const page = await searchWritingPage([ALPHA], {
      search: stub,
      catalog: CATALOG,
    });
    if ("error" in page) throw new Error("unexpected error");
    expect(page.articles[0].id).toBe("draft-notes");
    expect(page.articles[0].url).toBe(
      "https://medium.com/@tituslhy/draft-notes",
    );
  });
});

describe("searchWritingPage outage versus empty", () => {
  it("is SEARCH_UNAVAILABLE when a topic's stage 1 failed and nothing was merged", async () => {
    const stub = stubSearch({}, { [ALPHA]: "stage1_failed" });
    await expect(
      searchWritingPage([ALPHA], { search: stub, catalog: CATALOG }),
    ).resolves.toStrictEqual({ error: SEARCH_UNAVAILABLE });
  });

  it("is SEARCH_UNAVAILABLE when one topic failed and the other found nothing (ANY, not all)", async () => {
    const stub = stubSearch({}, { [ALPHA]: "stage1_failed", [BETA]: "none" });
    await expect(
      searchWritingPage([ALPHA, BETA], { search: stub, catalog: CATALOG }),
    ).resolves.toStrictEqual({
      error: SEARCH_UNAVAILABLE,
    });
  });

  it("is SEARCH_UNAVAILABLE when the search throws", async () => {
    const stub = jest.fn<Promise<FoundArticle[]>, Parameters<SearchStub>>(() =>
      Promise.reject(new Error("jev down")),
    );
    await expect(
      searchWritingPage([ALPHA], { search: stub, catalog: CATALOG }),
    ).resolves.toStrictEqual({ error: SEARCH_UNAVAILABLE });
  });

  it("is SEARCH_UNAVAILABLE when one topic throws and the other found nothing", async () => {
    const stub: SearchStub = jest.fn(
      async (topic: string, options?: SearchOptions) => {
        if (topic === ALPHA) throw new Error("jev down");
        options?.onTrace?.(traceWith("none"));
        return [];
      },
    );
    await expect(
      searchWritingPage([ALPHA, BETA], { search: stub, catalog: CATALOG }),
    ).resolves.toStrictEqual({
      error: SEARCH_UNAVAILABLE,
    });
  });

  it.each<SearchFallback>(["none", "single", "stage2_failed"])(
    "is exactly { articles: [], remaining: 0, note: NOTHING_FOUND } for fallback %s with no results",
    async (fallback) => {
      const stub = stubSearch({}, { [ALPHA]: fallback });
      const result = await searchWritingPage([ALPHA], {
        search: stub,
        catalog: CATALOG,
      });
      expect(result).toStrictEqual({
        articles: [],
        remaining: 0,
        note: NOTHING_FOUND,
      });
    },
  );

  it("returns a normal page when one topic failed but another found articles", async () => {
    const stub = stubSearch(
      { [BETA]: [foundOf(POST[5], 0.9, 3)] },
      { [ALPHA]: "stage1_failed" },
    );
    const result = await searchWritingPage([ALPHA, BETA], {
      search: stub,
      catalog: CATALOG,
    });
    expect(result).not.toHaveProperty("error");
    if ("error" in result) throw new Error("unexpected error");
    expect(result.articles.map((c) => c.id)).toEqual([ID.p5]);
    expect(result).not.toHaveProperty("note");
  });
});

describe("searchWritingPage when every hit is missing from the catalog", () => {
  it("returns exactly { articles: [], remaining: 0, note: NOTHING_FOUND }", async () => {
    const stub = stubSearch({
      [ALPHA]: [foundOf(GHOST, 0.9, 3)],
      [BETA]: [foundOf(GHOST, 0.8, 2)],
    });
    const result = await searchWritingPage([ALPHA, BETA], {
      search: stub,
      catalog: CATALOG,
    });
    expect(result).toStrictEqual({
      articles: [],
      remaining: 0,
      note: NOTHING_FOUND,
    });
  });
});

describe("nextWritingPage cursor handling", () => {
  it("returns BAD_CURSOR for a garbage cursor", () => {
    expect(
      nextWritingPage("not a cursor!", { catalog: CATALOG }),
    ).toStrictEqual({ error: BAD_CURSOR });
    expect(nextWritingPage("", { catalog: CATALOG })).toStrictEqual({
      error: BAD_CURSOR,
    });
    expect(nextWritingPage("abc=def", { catalog: CATALOG })).toStrictEqual({
      error: BAD_CURSOR,
    });
  });

  it("returns BAD_CURSOR for a tampered (truncated) cursor", () => {
    const cursor = encodeCursor([
      { id: ID.p1, topic: ALPHA, relevance: 0.5, score: 1 },
    ])!;
    expect(
      nextWritingPage(cursor.slice(0, -8), { catalog: CATALOG }),
    ).toStrictEqual({ error: BAD_CURSOR });
  });

  it("returns BAD_CURSOR for a wrong-version cursor", () => {
    const cursor = encodeJson({ v: 2, t: [ALPHA], r: [[ID.p1, 0, 0.5, 1]] });
    expect(nextWritingPage(cursor, { catalog: CATALOG })).toStrictEqual({
      error: BAD_CURSOR,
    });
  });

  it("returns { articles: [], remaining: 0, note: NO_MORE } when every id in the cursor is gone", () => {
    const cursor = encodeCursor([
      { id: "ffffffffffff", topic: ALPHA, relevance: 0.5, score: 1 },
    ])!;
    expect(nextWritingPage(cursor, { catalog: CATALOG })).toStrictEqual({
      articles: [],
      remaining: 0,
      note: NO_MORE,
    });
  });

  it("caps a cursor at MAX_CURSOR_ENTRIES rows: 3 served, 27 left", () => {
    const topics = [ALPHA, BETA, "gamma topic"];
    const entries = Array.from({ length: MAX_CURSOR_ENTRIES + 5 }, (_, i) => ({
      id: ID.p1,
      topic: topics[i % 3],
      relevance: 0.5,
      score: 1,
    }));
    const page = nextWritingPage(encodeCursor(entries)!, { catalog: CATALOG });
    if ("error" in page) throw new Error("unexpected error");
    expect(page.articles).toHaveLength(3);
    expect(page.remaining).toBe(MAX_CURSOR_ENTRIES - 3);
  });
});

// ---------------------------------------------------------------------------
// readArticle
// ---------------------------------------------------------------------------

describe("readArticle lookup", () => {
  it.each<[string, string]>([
    ["its post id", "a1b2c3d4e5f6"],
    ["its full Medium URL", "https://medium.com/@tituslhy/guide-a1b2c3d4e5f6"],
    [
      "the publication-style URL form",
      "https://medium.com/some-publication/guide-a1b2c3d4e5f6",
    ],
    ["its full slug (slug ending in the post id)", "guide-a1b2c3d4e5f6"],
    ["a bare slug", "guide"],
    ["an uppercase id", "A1B2C3D4E5F6"],
  ])("finds the Guide article by %s", (_label, input) => {
    const r = readArticle(input, undefined, CATALOG);
    expect(r).toMatchObject({ id: "a1b2c3d4e5f6", title: "Guide" });
  });

  it("finds an article without a Medium post id by its slug", () => {
    const r = readArticle("draft-notes", undefined, CATALOG);
    expect(r).toMatchObject({ id: "draft-notes", title: "Draft Notes" });
  });

  it("returns UNKNOWN_ARTICLE for an unknown id", () => {
    expect(readArticle("ffffffffffff", undefined, CATALOG)).toStrictEqual({
      error: UNKNOWN_ARTICLE,
    });
  });

  it("returns UNKNOWN_ARTICLE for a blank, non-string or over-500-character id, without crashing", () => {
    expect(readArticle("   ", undefined, CATALOG)).toStrictEqual({
      error: UNKNOWN_ARTICLE,
    });
    expect(readArticle("", undefined, CATALOG)).toStrictEqual({
      error: UNKNOWN_ARTICLE,
    });
    expect(
      readArticle(42 as unknown as string, undefined, CATALOG),
    ).toStrictEqual({ error: UNKNOWN_ARTICLE });
    expect(
      readArticle(undefined as unknown as string, undefined, CATALOG),
    ).toStrictEqual({ error: UNKNOWN_ARTICLE });
    expect(readArticle("a".repeat(501), undefined, CATALOG)).toStrictEqual({
      error: UNKNOWN_ARTICLE,
    });
  });
});

describe("readArticle whole article", () => {
  it("returns the full body with words, outline, sections, id, url and published date", () => {
    const r = readArticle("a1b2c3d4e5f6", undefined, CATALOG);
    expect(r).toStrictEqual({
      id: "a1b2c3d4e5f6",
      title: "Guide",
      url: GUIDE.url,
      published: "2024-02-02",
      words: GUIDE.words,
      outline: GUIDE.outline,
      sections: [
        { key: "(intro)", heading: "(intro)" },
        { key: "Getting started", heading: "Getting started" },
        { key: "Setup", heading: "Setup" },
        { key: "Setup (2)", heading: "Setup" },
      ],
      body: GUIDE.body,
    });
  });

  it("returns the whole article (no heading, no section key) for a blank section string", () => {
    const r = readArticle("a1b2c3d4e5f6", "   ", CATALOG);
    expect(r).not.toHaveProperty("error");
    expect(r).toMatchObject({ body: GUIDE.body });
    expect(r).not.toHaveProperty("heading");
  });
});

describe("readArticle section lookup", () => {
  it("returns a section by its exact key", () => {
    const r = readArticle("a1b2c3d4e5f6", "Setup (2)", CATALOG);
    expect(r).toMatchObject({
      id: "a1b2c3d4e5f6",
      heading: "Setup",
      body: "Second setup text.",
    });
  });

  it("returns the first occurrence for a repeated heading's base key", () => {
    const r = readArticle("a1b2c3d4e5f6", "Setup", CATALOG);
    expect(r).toMatchObject({ heading: "Setup", body: "First setup text." });
  });

  it("matches a section whose text differs only by a non-breaking space", () => {
    const r = readArticle("a1b2c3d4e5f6", "Getting started", CATALOG);
    expect(r).toMatchObject({
      heading: "Getting started",
      body: "Install the thing.",
    });
  });

  it("matches a section whose text differs only by case and extra spacing", () => {
    const r = readArticle("a1b2c3d4e5f6", "  GETTING   started ", CATALOG);
    expect(r).toMatchObject({
      heading: "Getting started",
      body: "Install the thing.",
    });
  });

  it("falls to the base tier when the only matching key carries a (2)-style suffix", () => {
    // The article has only "Getting started (2)"; the caller sends the base text.
    const r = readArticle("suffixed", "Getting started", CATALOG);
    expect(r).not.toHaveProperty("error");
    expect(r).toMatchObject({
      heading: "Getting started (2)",
      body: "Body of getting started.",
    });
  });

  it("returns the intro for the '(intro)' key", () => {
    const r = readArticle("a1b2c3d4e5f6", "(intro)", CATALOG);
    expect(r).toMatchObject({ heading: "(intro)", body: "Opening paragraph." });
  });

  it("returns an error listing the first 20 valid keys, and does not echo the caller's text", () => {
    const probe = "zq-probe-7781";
    const r = readArticle("c1c2c3d4e5f6", probe, CATALOG);
    expect(r).toHaveProperty("error");
    const { error } = r as { error: string };
    const keys = [
      "(intro)",
      ...Array.from({ length: 19 }, (_, i) => `Topic ${pad2(i + 1)}`),
    ];
    expect(error).toBe(
      `That article has no section with that name. Pass one of these keys: ${keys.join(" | ")}`,
    );
    expect(error).not.toContain(probe);
    expect(error).not.toContain("Topic 20");
  });

  it("returns an error for a numbered name with no such key, instead of the first base match", () => {
    // GUIDE has "Setup" and "Setup (2)" only; "Setup (3)" must not quietly return the first "Setup".
    const r = readArticle("a1b2c3d4e5f6", "Setup (3)", CATALOG);
    expect(r).toStrictEqual({
      error:
        "That article has no section with that name. Pass one of these keys: (intro) | Getting started | Setup | Setup (2)",
    });
  });

  it("still matches a suffix-less 'Setup' to the exact key 'Setup' (the first occurrence)", () => {
    const r = readArticle("a1b2c3d4e5f6", "Setup", CATALOG);
    expect(r).toMatchObject({ heading: "Setup", body: "First setup text." });
  });

  it("still reaches 'Getting started (2)' from 'Getting started' when no exact or normalized key matches", () => {
    const r = readArticle("suffixed", "Getting started", CATALOG);
    expect(r).toMatchObject({
      heading: "Getting started (2)",
      body: "Body of getting started.",
    });
  });

  it("returns an error (not the whole article) for a non-string section", () => {
    const r = readArticle("a1b2c3d4e5f6", 3 as unknown as string, CATALOG);
    expect(r).toHaveProperty("error");
    expect(r).not.toHaveProperty("body");
    expect((r as { error: string }).error).toMatch(/^section must be text/);
  });
});

// ---------------------------------------------------------------------------
// browseWriting
// ---------------------------------------------------------------------------

describe("browseWriting with a fake catalog and themes", () => {
  const themes: Themes = {
    themes: [
      { id: "t-one", name: "Theme One", description: "First" },
      { id: "t-empty", name: "Empty", description: "Nothing here" },
      { id: "t-two", name: "Theme Two", description: "Second" },
    ],
    assignments: {
      "old-zebra": ["t-one"],
      "new-alpha": ["t-one", "t-two"],
      "new-beta": ["t-two"],
      "oldest-w": ["t-two"],
      unthemed: [],
    },
    reviewed: {},
    themesReviewed: true,
  };
  const pick = (
    slug: string,
    id: string,
    title: string,
    publishedAt: string,
  ): Article =>
    makeArticle({
      slug,
      title,
      url: medium(slug, id),
      publishedAt,
      body: "Body.",
    });
  // Catalog order is deliberately scrambled.
  const articles = [
    pick("oldest-w", "00000000d001", "Oldest W", "2023-06-01T10:00:00.000Z"),
    pick("old-zebra", "00000000d002", "Zebra", "2024-01-05T10:00:00.000Z"),
    pick("new-beta", "00000000d003", "Beta", "2025-03-01T10:00:00.000Z"),
    pick("new-alpha", "00000000d004", "Alpha", "2025-03-01T10:00:00.000Z"),
  ];

  it("lists themes in file order, skipping empty ones", () => {
    const out = browseWriting(articles, themes);
    expect(out.themes.map((t) => t.id)).toEqual(["t-one", "t-two"]);
    expect(out.themes.map((t) => [t.name, t.description])).toEqual([
      ["Theme One", "First"],
      ["Theme Two", "Second"],
    ]);
  });

  it("orders each theme's articles newest first, ties by title", () => {
    const out = browseWriting(articles, themes);
    const idsOf = (themeId: string) =>
      out.themes.find((t) => t.id === themeId)!.articles.map((a) => a.title);
    // Alpha and Beta share a date; Alpha comes first by title.
    expect(idsOf("t-two")).toEqual(["Alpha", "Beta", "Oldest W"]);
    expect(idsOf("t-one")).toEqual(["Alpha", "Zebra"]);
  });

  it("lists an article assigned to two themes under both", () => {
    const out = browseWriting(articles, themes);
    const inOne = out.themes
      .find((t) => t.id === "t-one")!
      .articles.map((a) => a.title);
    const inTwo = out.themes
      .find((t) => t.id === "t-two")!
      .articles.map((a) => a.title);
    expect(inOne).toContain("Alpha");
    expect(inTwo).toContain("Alpha");
  });

  it("gives each article exactly { id, title, published, summary }", () => {
    const out = browseWriting(articles, themes);
    const zebra = out.themes
      .find((t) => t.id === "t-one")!
      .articles.find((a) => a.title === "Zebra")!;
    expect(zebra).toStrictEqual({
      id: mediumPostId(articles[1].url) ?? articles[1].slug,
      title: "Zebra",
      published: "2024-01-05",
      summary: articles[1].summary,
    });
  });
});

describe("browseWriting over the real corpus and themes", () => {
  const themes = themesFile as Themes;

  it("matches the theme order and article ids in renderWritingTree's output", () => {
    // Parse the tree text line by line: "### name — description" opens a theme, "- <id> ..." lists an article.
    const parsed: { header: string; ids: string[] }[] = [];
    for (const line of renderWritingTree(ARTICLES, themes).split("\n")) {
      if (line.startsWith("### ")) parsed.push({ header: line, ids: [] });
      else {
        const m = line.match(/^- (\S+) /);
        if (m) parsed[parsed.length - 1].ids.push(m[1]);
      }
    }

    const out = browseWriting();
    expect(parsed).toEqual(
      out.themes.map((t) => ({
        header: `### ${t.name} — ${t.description}`,
        ids: t.articles.map((a) => a.id),
      })),
    );
  });

  it("lists every corpus article under at least one theme", () => {
    const seen = new Set(
      browseWriting().themes.flatMap((t) => t.articles.map((a) => a.id)),
    );
    const missing = ARTICLES.filter(
      (a) => !seen.has(mediumPostId(a.url) ?? a.slug),
    ).map((a) => a.slug);
    expect(missing).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Logging
// ---------------------------------------------------------------------------

describe("logging", () => {
  it("contains no console. calls (a caller's topics and cursors must never be logged)", () => {
    const source = readFileSync(path.join(__dirname, "mcp-writing.ts"), "utf8");
    expect(source).not.toMatch(/console\./);
  });
});
