import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseFeed, type FeedPost } from "./feed";
import { isBudgetError, prSummary, syncArticles, type Drafter } from "./sync";
import type { Parsed } from "./parse";
import type { Note, Notes, ThemeInput } from "./draft";
import type { Article } from "../../lib/articles";
import type { Theme, Themes } from "../../lib/writing-tree";
import { TREE_MAX_CHARS } from "../../lib/search-config";
import type { Section } from "../../lib/article-sections";

// Everything here runs on a saved copy of Medium's feed and on the real content files. Nothing touches the network,
// the OpenAI API, or the repo's content/ directory (syncArticles is pure).

const FIXTURE_XML = readFileSync(join(__dirname, "fixtures", "medium-feed-2026-11-30.xml"), "utf8");
const CONTENT = join(__dirname, "..", "..", "content");
const CORPUS = JSON.parse(readFileSync(join(CONTENT, "articles.json"), "utf8")) as Article[];
const NOTES = JSON.parse(readFileSync(join(CONTENT, "article-notes.json"), "utf8")) as Notes;
const THEMES = JSON.parse(readFileSync(join(CONTENT, "article-themes.json"), "utf8")) as Themes;
const FEED: FeedPost[] = parseFeed(FIXTURE_XML);

// structuredClone is not defined in this Jest environment.
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const BOUNCER_ID = "f115d5ddac55";
const BOUNCER = `your-ai-agent-needs-a-bouncer-${BOUNCER_ID}`;
const BOUNCER_TITLE = "Your AI Agent Needs a Bouncer";
const BOUNCER_URL = "https://medium.com/@tituslhy/your-ai-agent-needs-a-bouncer-f115d5ddac55";
const MERGE_SENTENCE =
  "Merging approves these notes and the desk. To change one, edit `content/article-notes.json` or `content/article-themes.json` on this branch first.";

/** A fake drafter. Every method is a jest.fn so tests can check whether it was called. */
function fakeDrafter(overrides: Partial<Drafter> = {}) {
  return {
    note: jest.fn(async (_a: Parsed): Promise<Note> => ({ summary: "A fake summary.", keywords: ["a", "b"], reviewed: false })),
    sections: jest.fn(async (_a: Parsed, _sections: Section[], keys: string[]): Promise<Record<string, string>> =>
      Object.fromEntries(keys.slice(0, 1).map((key) => [key, "A fake section note."])),
    ),
    theme: jest.fn(async (_a: ThemeInput, _themes: Theme[]): Promise<string[]> => ["blockchain"]),
    ...overrides,
  };
}

/** The real corpus, notes and themes with the Bouncer article's data removed, so it looks new to the sync. */
function withoutBouncer() {
  const corpus = clone(CORPUS).filter((a) => a.slug !== BOUNCER);
  const notes = clone(NOTES);
  delete notes[BOUNCER];
  const themes = clone(THEMES);
  delete themes.assignments[BOUNCER];
  delete themes.reviewed[BOUNCER];
  return { corpus, notes, themes };
}

/** A feed post that the feed reader marks as truncated, with an id that is not in the corpus. */
const TRUNCATED_POST: FeedPost = {
  ...FEED[0],
  id: "abcdef012345",
  url: "https://medium.com/@tituslhy/a-truncated-post-abcdef012345",
  title: "A Truncated Post",
  html: '<p class="medium-feed-snippet">x</p>',
};

describe("syncArticles: nothing new", () => {
  it("adds nothing when every feed post is already in the corpus", async () => {
    const drafter = fakeDrafter();
    const corpusBefore = clone(CORPUS);
    const notesBefore = clone(NOTES);
    const themesBefore = clone(THEMES);

    const result = await syncArticles({ feed: FEED, corpus: CORPUS, notes: NOTES, themes: THEMES, drafter });

    expect(result.added).toEqual([]);
    expect(result.skipped).toEqual([]);
    expect(drafter.note).not.toHaveBeenCalled();
    expect(drafter.sections).not.toHaveBeenCalled();
    expect(drafter.theme).not.toHaveBeenCalled();
    expect(result.feedFiles).toEqual({});
    // The sync keeps the corpus newest first, so compare by slug: nothing added or changed, whatever order the file had.
    const bySlug = (list: Article[]) => [...list].sort((x, y) => x.slug.localeCompare(y.slug));
    expect(bySlug(result.corpus)).toEqual(bySlug(corpusBefore));
    expect(result.notes).toEqual(notesBefore);
    expect(result.themes).toEqual(themesBefore);
  });
});

describe("syncArticles: one new post", () => {
  it("adds exactly the removed post, with reviewed notes and themes", async () => {
    const { corpus, notes, themes } = withoutBouncer();
    const drafter = fakeDrafter();

    const result = await syncArticles({ feed: FEED, corpus, notes, themes, drafter });

    expect(result.added.map((a) => a.slug)).toEqual([BOUNCER]);
    expect(result.skipped).toEqual([]);
    expect(result.notes[BOUNCER].reviewed).toBe(true);
    expect(result.themes.assignments[BOUNCER]).toEqual(["blockchain"]);
    expect(result.themes.reviewed[BOUNCER]).toBe(true);
    expect(result.themes.themesReviewed).toBe(THEMES.themesReviewed);
  });

  it("leaves every other article's notes and theme flags exactly as they were", async () => {
    const { corpus, notes, themes } = withoutBouncer();

    const result = await syncArticles({ feed: FEED, corpus, notes, themes, drafter: fakeDrafter() });

    for (const slug of Object.keys(notes)) {
      expect(result.notes[slug]).toEqual(NOTES[slug]);
    }
    for (const slug of Object.keys(themes.assignments)) {
      expect(result.themes.assignments[slug]).toEqual(THEMES.assignments[slug]);
    }
    for (const slug of Object.keys(themes.reviewed)) {
      expect(result.themes.reviewed[slug]).toEqual(THEMES.reviewed[slug]);
    }
  });

  it("puts the new article in its newest-first place in a corpus of the original length", async () => {
    const { corpus, notes, themes } = withoutBouncer();

    const result = await syncArticles({ feed: FEED, corpus, notes, themes, drafter: fakeDrafter() });

    expect(result.corpus).toHaveLength(CORPUS.length);
    const dates = result.corpus.map((a) => a.publishedAt);
    expect(dates).toEqual([...dates].sort().reverse());

    // Its place is set by its date, not by which article is newest today: one slot after every other article that is newer.
    const added = result.corpus.find((a) => a.slug === BOUNCER);
    expect(added).toBeDefined();
    const addedTime = Date.parse(added!.publishedAt);
    const newerElsewhere = result.corpus.filter((a) => a.slug !== BOUNCER && Date.parse(a.publishedAt) > addedTime).length;
    expect(result.corpus[newerElsewhere].slug).toBe(BOUNCER);
  });

  it("gives the added article the drafter's summary, keywords and section notes", async () => {
    const { corpus, notes, themes } = withoutBouncer();

    const result = await syncArticles({ feed: FEED, corpus, notes, themes, drafter: fakeDrafter() });

    const added = result.added[0];
    expect(added.summary).toBe("A fake summary.");
    expect(added.keywords).toEqual(["a", "b"]);
    expect(added.sectionNotes).toBeDefined();
    expect(Object.values(added.sectionNotes ?? {})).toEqual(["A fake section note."]);
    expect(result.notes[BOUNCER].sections).toEqual(added.sectionNotes);
  });

  it("maps the added slug to its feed post", async () => {
    const { corpus, notes, themes } = withoutBouncer();

    const result = await syncArticles({ feed: FEED, corpus, notes, themes, drafter: fakeDrafter() });

    expect(Object.keys(result.feedFiles)).toEqual([BOUNCER]);
    expect(result.feedFiles[BOUNCER].id).toBe(BOUNCER_ID);
  });

  it("does not mutate its inputs", async () => {
    const { corpus, notes, themes } = withoutBouncer();
    const corpusBefore = clone(corpus);
    const notesBefore = clone(notes);
    const themesBefore = clone(themes);

    await syncArticles({ feed: FEED, corpus, notes, themes, drafter: fakeDrafter() });

    expect(corpus).toEqual(corpusBefore);
    expect(notes).toEqual(notesBefore);
    expect(themes).toEqual(themesBefore);
  });
});

describe("syncArticles: pretendNew", () => {
  it("treats a corpus article with a feed post as new, on the full data", async () => {
    const drafter = fakeDrafter();

    const result = await syncArticles({
      feed: FEED,
      corpus: CORPUS,
      notes: NOTES,
      themes: THEMES,
      drafter,
      pretendNew: BOUNCER,
    });

    expect(result.added.map((a) => a.slug)).toEqual([BOUNCER]);
    expect(result.corpus.filter((a) => a.slug === BOUNCER)).toHaveLength(1);
    expect(result.corpus).toHaveLength(CORPUS.length);
    expect(drafter.note).toHaveBeenCalledTimes(1);
    expect(result.feedFiles[BOUNCER].id).toBe(BOUNCER_ID);
  });

  it.each([
    ["a slug not in the corpus", "nope"],
    ["a slug with invalid characters", "../x"],
    ["a corpus slug with no feed post", CORPUS[CORPUS.length - 1].slug],
  ])("rejects %s before any drafter call", async (_label, pretendNew) => {
    const drafter = fakeDrafter();

    await expect(
      syncArticles({ feed: FEED, corpus: CORPUS, notes: NOTES, themes: THEMES, drafter, pretendNew }),
    ).rejects.toThrow();
    expect(drafter.note).not.toHaveBeenCalled();
    expect(drafter.sections).not.toHaveBeenCalled();
    expect(drafter.theme).not.toHaveBeenCalled();
  });
});

describe("syncArticles: drafter failures", () => {
  it("rejects when drafter.note rejects", async () => {
    const { corpus, notes, themes } = withoutBouncer();
    const drafter = fakeDrafter({ note: jest.fn().mockRejectedValue(new Error("boom")) });

    await expect(syncArticles({ feed: FEED, corpus, notes, themes, drafter })).rejects.toThrow("boom");
  });

  it("rejects when the note summary pushes the writing tree past TREE_MAX_CHARS", async () => {
    const { corpus, notes, themes } = withoutBouncer();
    const drafter = fakeDrafter({
      note: jest.fn(async (): Promise<Note> => ({ summary: "x".repeat(40_000), keywords: ["a"], reviewed: false })),
    });

    await expect(syncArticles({ feed: FEED, corpus, notes, themes, drafter })).rejects.toThrow();
    expect(TREE_MAX_CHARS).toBeLessThan(40_000);
  });

  it("rejects when the drafter assigns no theme", async () => {
    const { corpus, notes, themes } = withoutBouncer();
    const drafter = fakeDrafter({ theme: jest.fn(async () => []) });

    await expect(syncArticles({ feed: FEED, corpus, notes, themes, drafter })).rejects.toThrow();
  });

  it("rejects when the drafter assigns an unknown theme id", async () => {
    const { corpus, notes, themes } = withoutBouncer();
    const drafter = fakeDrafter({ theme: jest.fn(async () => ["no-such-theme"]) });

    await expect(syncArticles({ feed: FEED, corpus, notes, themes, drafter })).rejects.toThrow();
  });
});

describe("syncArticles: truncated feed posts", () => {
  it("skips a truncated post with a reason, without adding it or calling the drafter", async () => {
    const drafter = fakeDrafter();

    const result = await syncArticles({
      feed: [...FEED, TRUNCATED_POST],
      corpus: CORPUS,
      notes: NOTES,
      themes: THEMES,
      drafter,
    });

    expect(result.added).toEqual([]);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0].title).toBe("A Truncated Post");
    expect(result.skipped[0].reason).toMatch(/^truncated/);
    expect(drafter.note).not.toHaveBeenCalled();
    expect(result.corpus.some((a) => a.slug.endsWith("abcdef012345"))).toBe(false);
  });
});

describe("prSummary", () => {
  it("names the added article, its desk, its notes, the skipped post and the merge sentence", async () => {
    const { corpus, notes, themes } = withoutBouncer();
    const result = await syncArticles({
      feed: [...FEED, TRUNCATED_POST],
      corpus,
      notes,
      themes,
      drafter: fakeDrafter(),
    });

    const md = prSummary(result, result.themes);

    expect(md).toContain(`[${BOUNCER_TITLE}](${BOUNCER_URL})`);
    expect(md).toContain("2026-10-16");
    expect(md).toContain(String(result.added[0].words));
    const blockchain = THEMES.themes.find((t) => t.id === "blockchain") as Theme;
    expect(md).toContain(blockchain.name);
    expect(md).toContain("A fake summary.");
    expect(md).toContain("A fake section note.");
    expect(md).toContain("A Truncated Post");
    expect(md).toContain(MERGE_SENTENCE);
  });
});

describe("syncArticles: around hook", () => {
  /** A drafter whose calls and around wrapper are recorded in order. */
  function recordingDrafter(events: string[], opts: { failNote?: Error } = {}) {
    const aroundImpl = async <T,>(_slug: string, run: () => Promise<T>): Promise<T> => {
      events.push("around-start");
      try {
        return await run();
      } finally {
        events.push("around-end");
      }
    };
    // jest.fn drops the generic signature, so keep the Drafter type on the mock.
    const around = jest.fn(aroundImpl) as unknown as NonNullable<Drafter["around"]> & jest.Mock;
    const drafter = {
      note: jest.fn(async (_a: Parsed): Promise<Note> => {
        events.push("note");
        if (opts.failNote) throw opts.failNote;
        return { summary: "A fake summary.", keywords: ["a", "b"], reviewed: false };
      }),
      sections: jest.fn(async (_a: Parsed, _sections: Section[], keys: string[]): Promise<Record<string, string>> => {
        events.push("sections");
        return Object.fromEntries(keys.slice(0, 1).map((key) => [key, "A fake section note."]));
      }),
      theme: jest.fn(async (_a: ThemeInput, _themes: Theme[]): Promise<string[]> => {
        events.push("theme");
        return ["blockchain"];
      }),
      around,
    };
    return { drafter, around };
  }

  it("wraps the note, sections and theme calls for the one new article, in order", async () => {
    const { corpus, notes, themes } = withoutBouncer();
    const events: string[] = [];
    const { drafter } = recordingDrafter(events);

    await syncArticles({ feed: FEED, corpus, notes, themes, drafter });

    expect(events).toEqual(["around-start", "note", "sections", "theme", "around-end"]);
  });

  it("calls around exactly once, with the added article's slug", async () => {
    const { corpus, notes, themes } = withoutBouncer();
    const { drafter, around } = recordingDrafter([]);

    await syncArticles({ feed: FEED, corpus, notes, themes, drafter });

    expect(around).toHaveBeenCalledTimes(1);
    expect(around.mock.calls[0][0]).toBe(BOUNCER);
  });

  it("rejects with the original error when note rejects inside around", async () => {
    const { corpus, notes, themes } = withoutBouncer();
    const err = new Error("note failed");
    const events: string[] = [];
    const { drafter, around } = recordingDrafter(events, { failNote: err });

    await expect(syncArticles({ feed: FEED, corpus, notes, themes, drafter })).rejects.toBe(err);
    expect(around).toHaveBeenCalledTimes(1);
    expect(events).toEqual(["around-start", "note", "around-end"]);
  });

  it("never calls around when nothing is new", async () => {
    const { drafter, around } = recordingDrafter([]);

    const result = await syncArticles({ feed: FEED, corpus: CORPUS, notes: NOTES, themes: THEMES, drafter });

    expect(result.added).toEqual([]);
    expect(around).not.toHaveBeenCalled();
  });
});

describe("isBudgetError", () => {
  it.each<[string, unknown, boolean]>([
    ["a 429 with code insufficient_quota", Object.assign(new Error("429"), { status: 429, code: "insufficient_quota" }), true],
    ["insufficient_quota nested under error.code", Object.assign(new Error("429"), { status: 429, error: { code: "insufficient_quota" } }), true],
    ["code billing_hard_limit_reached", Object.assign(new Error("x"), { code: "billing_hard_limit_reached" }), true],
    ["code budget_exceeded", Object.assign(new Error("x"), { code: "budget_exceeded" }), true],
    ["message 'exceeded your current quota'", new Error("You exceeded your current quota, please check your plan"), true],
    ["message 'billing hard limit'", new Error("Billing hard limit has been reached"), true],
    ["message 'budget ... exceeded'", new Error("The monthly budget was exceeded"), true],
    ["a plain Error('boom')", new Error("boom"), false],
    ["a 429 with code rate_limit_exceeded", Object.assign(new Error("429"), { status: 429, code: "rate_limit_exceeded" }), false],
    ["null", null, false],
    ["undefined", undefined, false],
    ["a bare string", "insufficient_quota", false],
    ["a number", 429, false],
  ])("returns the right answer for %s", (_label, err, expected) => {
    expect(isBudgetError(err)).toBe(expected);
  });
});
