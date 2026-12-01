import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { runSyncCli } from "./sync-cli";
import type { Drafter } from "./sync";
import type { Note } from "./draft";
import type { Parsed } from "./parse";

// The CLI runs against a temp copy of the real content files. The repo's content/ directory is never written.

const REAL_CONTENT = join(__dirname, "..", "..", "content");
const CONTENT_FILES = ["articles.json", "articles-meta.json", "article-notes.json", "article-themes.json"];
const FIXTURE = join(__dirname, "fixtures", "medium-feed-2026-11-30.xml");
const FIXTURE_XML = readFileSync(FIXTURE, "utf8");

const BOUNCER = "your-ai-agent-needs-a-bouncer-f115d5ddac55";
const BOUNCER_TITLE = "Your AI Agent Needs a Bouncer";
const MERGE_SENTENCE =
  "Merging approves these notes and the desk. To change one, edit `content/article-notes.json` or `content/article-themes.json` on this branch first.";

type CliEnv = Parameters<typeof runSyncCli>[0];

/** A fake drafter. Its note, section and theme calls are jest.fn so tests can check whether they ran. */
function fakeDrafter(note?: jest.Mock): Drafter {
  return {
    note: note ?? jest.fn(async (_a: Parsed): Promise<Note> => ({ summary: "A fake summary.", keywords: ["a", "b"], reviewed: false })),
    sections: jest.fn(async (_a, _sections, keys: string[]) => Object.fromEntries(keys.slice(0, 1).map((k) => [k, "A fake section note."]))),
    theme: jest.fn(async () => ["blockchain"]),
  } as unknown as Drafter;
}

let contentDir: string;
let outDir: string;

beforeEach(() => {
  contentDir = mkdtempSync(join(os.tmpdir(), "sync-cli-content-"));
  outDir = mkdtempSync(join(os.tmpdir(), "sync-cli-out-"));
  for (const file of CONTENT_FILES) copyFileSync(join(REAL_CONTENT, file), join(contentDir, file));
});

afterEach(() => {
  rmSync(contentDir, { recursive: true, force: true });
  rmSync(outDir, { recursive: true, force: true });
});

/** Every content file's exact bytes, so "byte-identical" is checked, not just "parses the same". */
const snapshot = () => Object.fromEntries(CONTENT_FILES.map((f) => [f, readFileSync(join(contentDir, f))]));

/** Builds the CLI env and keeps the log and error lines. */
function cliEnv(argv: string[], overrides: Partial<CliEnv> = {}) {
  const logs: string[] = [];
  const errors: string[] = [];
  const env: CliEnv = {
    argv,
    contentDir,
    fetchFeedXml: jest.fn(async () => ({ status: 200, text: FIXTURE_XML })),
    makeDrafter: jest.fn(() => fakeDrafter()),
    log: (m: string) => logs.push(m),
    error: (m: string) => errors.push(m),
    ...overrides,
  };
  return { env, logs, errors };
}

const out = (name: string) => join(outDir, name);

describe("runSyncCli: nothing new", () => {
  it("returns 0, logs that nothing is new, and writes only the nothing_new status", async () => {
    const before = snapshot();
    const { env, logs, errors } = cliEnv(["--feed", FIXTURE, "--status", out("status.txt"), "--summary", out("summary.md"), "--title", out("title.txt")]);

    const code = await runSyncCli(env);

    expect(code).toBe(0);
    expect(errors).toEqual([]);
    expect(logs).toContain("Nothing new in the feed.");
    expect(snapshot()).toEqual(before);
    expect(env.makeDrafter).not.toHaveBeenCalled();
    expect(readFileSync(out("status.txt"), "utf8").trim()).toBe("nothing_new");
    expect(existsSync(out("summary.md"))).toBe(false);
  });

  it("never calls around on the drafter when nothing is new", async () => {
    const events: string[] = [];
    const around = jest.fn(async <T,>(_slug: string, run: () => Promise<T>): Promise<T> => {
      events.push("around-start");
      const r = await run();
      events.push("around-end");
      return r;
    });
    const drafter = { ...fakeDrafter(), around } as unknown as Drafter;
    const { env } = cliEnv(["--feed", FIXTURE, "--status", out("status.txt")], { makeDrafter: jest.fn(() => drafter) });

    const code = await runSyncCli(env);

    expect(code).toBe(0);
    expect(env.makeDrafter).not.toHaveBeenCalled();
    expect(around).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it("reads the feed from fetchFeedXml when no --feed is given", async () => {
    const { env, logs } = cliEnv(["--status", out("status.txt")]);

    const code = await runSyncCli(env);

    expect(code).toBe(0);
    expect(env.fetchFeedXml).toHaveBeenCalledTimes(1);
    expect(logs).toContain("Nothing new in the feed.");
  });
});

describe("runSyncCli: something new", () => {
  it("writes the content files, the feed post, the PR body and title, and status added", async () => {
    const { env, errors } = cliEnv(["--feed", FIXTURE, "--pretend-new", BOUNCER, "--summary", out("summary.md"), "--title", out("title.txt"), "--status", out("status.txt")]);

    const code = await runSyncCli(env);

    expect(code).toBe(0);
    expect(errors).toEqual([]);
    expect(env.makeDrafter).toHaveBeenCalledTimes(1);
    for (const file of CONTENT_FILES) expect(existsSync(join(contentDir, file))).toBe(true);
    expect(existsSync(join(contentDir, "feed-posts", `${BOUNCER}.json`))).toBe(true);
    expect(JSON.parse(readFileSync(join(contentDir, "feed-posts", `${BOUNCER}.json`), "utf8")).id).toBe("f115d5ddac55");

    const articles = JSON.parse(readFileSync(join(contentDir, "articles.json"), "utf8")) as { slug: string }[];
    expect(articles).toHaveLength(JSON.parse(readFileSync(join(REAL_CONTENT, "articles.json"), "utf8")).length);
    expect(articles.filter((a) => a.slug === BOUNCER)).toHaveLength(1);

    const meta = JSON.parse(readFileSync(join(contentDir, "articles-meta.json"), "utf8"));
    expect(meta.count).toBe(articles.length);

    const summary = readFileSync(out("summary.md"), "utf8");
    expect(summary).toContain(BOUNCER_TITLE);
    expect(summary).toContain(MERGE_SENTENCE);

    expect(readFileSync(out("title.txt"), "utf8").trim()).toBe(`New article: ${BOUNCER_TITLE}`);
    expect(readFileSync(out("status.txt"), "utf8").trim()).toBe("added");
  });

  it("calls the drafter's around hook once for the added article, wrapping note, sections and theme in order", async () => {
    const events: string[] = [];
    const around = jest.fn(async <T,>(slug: string, run: () => Promise<T>): Promise<T> => {
      events.push("around-start:" + slug);
      const r = await run();
      events.push("around-end");
      return r;
    });
    const fake = fakeDrafter();
    const drafter = {
      note: jest.fn(async (a: Parsed) => {
        events.push("note");
        return (fake.note as unknown as (p: Parsed) => Promise<Note>)(a);
      }),
      sections: jest.fn(async (a: Parsed, sections: unknown, keys: string[]) => {
        events.push("sections");
        return (fake.sections as unknown as (...x: unknown[]) => Promise<Record<string, string>>)(a, sections, keys);
      }),
      theme: jest.fn(async (...args: unknown[]) => {
        events.push("theme");
        return (fake.theme as unknown as (...x: unknown[]) => Promise<string[]>)(...args);
      }),
      around,
    } as unknown as Drafter;
    const { env, errors } = cliEnv(
      ["--feed", FIXTURE, "--pretend-new", BOUNCER, "--summary", out("summary.md"), "--title", out("title.txt"), "--status", out("status.txt")],
      { makeDrafter: jest.fn(() => drafter) },
    );

    const code = await runSyncCli(env);

    expect(code).toBe(0);
    expect(errors).toEqual([]);
    expect(env.makeDrafter).toHaveBeenCalledTimes(1);
    expect(around).toHaveBeenCalledTimes(1);
    expect(around.mock.calls[0][0]).toBe(BOUNCER);
    expect(events).toEqual([`around-start:${BOUNCER}`, "note", "sections", "theme", "around-end"]);
    for (const file of CONTENT_FILES) expect(existsSync(join(contentDir, file))).toBe(true);
    expect(existsSync(join(contentDir, "feed-posts", `${BOUNCER}.json`))).toBe(true);
    expect(readFileSync(out("status.txt"), "utf8").trim()).toBe("added");
  });
});

describe("runSyncCli: budget and other drafting errors", () => {
  it("on an OpenAI budget error writes nothing to contentDir, logs the budget line, and returns 0", async () => {
    const before = snapshot();
    const budgetError = Object.assign(new Error("429"), { status: 429, code: "insufficient_quota" });
    const { env, logs, errors } = cliEnv(
      ["--feed", FIXTURE, "--pretend-new", BOUNCER, "--summary", out("summary.md"), "--title", out("title.txt"), "--status", out("status.txt")],
      { makeDrafter: jest.fn(() => fakeDrafter(jest.fn().mockRejectedValue(budgetError))) },
    );

    const code = await runSyncCli(env);

    expect(code).toBe(0);
    expect(errors).toEqual([]);
    expect(logs).toContain("OpenAI budget for the articles key is used up; nothing added, will retry next run.");
    expect(snapshot()).toEqual(before);
    expect(existsSync(join(contentDir, "feed-posts"))).toBe(false);
    expect(existsSync(out("summary.md"))).toBe(false);
    expect(readFileSync(out("status.txt"), "utf8").trim()).toBe("budget_exhausted");
  });

  it("on any other drafting error returns 1, writes no content and no status file", async () => {
    const before = snapshot();
    const { env, errors } = cliEnv(
      ["--feed", FIXTURE, "--pretend-new", BOUNCER, "--summary", out("summary.md"), "--title", out("title.txt"), "--status", out("status.txt")],
      { makeDrafter: jest.fn(() => fakeDrafter(jest.fn().mockRejectedValue(new Error("boom")))) },
    );

    const code = await runSyncCli(env);

    expect(code).toBe(1);
    expect(errors.some((m) => m.includes("boom"))).toBe(true);
    expect(snapshot()).toEqual(before);
    expect(existsSync(join(contentDir, "feed-posts"))).toBe(false);
    expect(existsSync(out("status.txt"))).toBe(false);
    expect(existsSync(out("summary.md"))).toBe(false);
  });
});

describe("runSyncCli: feed and flag errors", () => {
  it("returns 1 when fetchFeedXml returns a 403, and writes nothing", async () => {
    const before = snapshot();
    const { env, errors } = cliEnv(["--status", out("status.txt")], {
      fetchFeedXml: jest.fn(async () => ({ status: 403, text: "Forbidden" })),
    });

    const code = await runSyncCli(env);

    expect(code).toBe(1);
    expect(errors.length).toBeGreaterThan(0);
    expect(env.makeDrafter).not.toHaveBeenCalled();
    expect(snapshot()).toEqual(before);
    expect(existsSync(out("status.txt"))).toBe(false);
  });

  it("returns 1 when the --feed file has no <item>, and writes nothing", async () => {
    const before = snapshot();
    const emptyFeed = join(outDir, "empty-feed.xml");
    writeFileSync(emptyFeed, '<?xml version="1.0"?><rss version="2.0"><channel><title>Empty</title></channel></rss>');
    const { env, errors } = cliEnv(["--feed", emptyFeed, "--status", out("status.txt")]);

    const code = await runSyncCli(env);

    expect(code).toBe(1);
    expect(errors.length).toBeGreaterThan(0);
    expect(env.makeDrafter).not.toHaveBeenCalled();
    expect(snapshot()).toEqual(before);
    expect(existsSync(out("status.txt"))).toBe(false);
  });

  it("returns 1 for a bad --pretend-new and never makes the drafter", async () => {
    const before = snapshot();
    const { env, errors } = cliEnv(["--feed", FIXTURE, "--pretend-new", "nope", "--status", out("status.txt")]);

    const code = await runSyncCli(env);

    expect(code).toBe(1);
    expect(errors.length).toBeGreaterThan(0);
    expect(env.makeDrafter).not.toHaveBeenCalled();
    expect(snapshot()).toEqual(before);
    expect(existsSync(out("status.txt"))).toBe(false);
  });
});
