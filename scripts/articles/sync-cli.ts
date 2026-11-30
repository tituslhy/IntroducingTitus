/**
 * The command-line side of the feed sync, with its edges injected so tests can
 * run it against a temp directory and a fake drafter. scripts/sync-articles.ts wires the real ones.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Article } from "../../lib/articles";
import type { Themes } from "../../lib/writing-tree";
import { sortKeys, sortRecord, type Notes } from "./draft";
import { parseFeed } from "./feed";
import { isBudgetError, prSummary, syncArticles, type Drafter } from "./sync";

export type CliEnv = {
  /** The flags: --feed <file>, --pretend-new <slug>, --summary <path>, --title <path>, --status <path>. */
  argv: string[];
  /** Where articles.json, article-notes.json and the rest live (content/). */
  contentDir: string;
  fetchFeedXml: () => Promise<{ status: number; text: string }>;
  /** Called only when a drafting call is actually needed. */
  makeDrafter: () => Drafter;
  log: (message: string) => void;
  error: (message: string) => void;
};

const BUDGET_MESSAGE = "OpenAI budget for the articles key is used up; nothing added, will retry next run.";

const flagValue = (argv: string[], name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};

const readJson = <T>(path: string, fallback: T): T => (existsSync(path) ? (JSON.parse(readFileSync(path, "utf-8")) as T) : fallback);

/** Returns the exit code. Writes the content files only when something was added. */
export async function runSyncCli(env: CliEnv): Promise<number> {
  const { argv, contentDir, log, error } = env;
  const feedFile = flagValue(argv, "--feed");
  const pretendNew = flagValue(argv, "--pretend-new");
  const summaryPath = flagValue(argv, "--summary");
  const titlePath = flagValue(argv, "--title");
  const statusPath = flagValue(argv, "--status");
  const status = (value: string) => statusPath && writeFileSync(statusPath, value + "\n");

  let xml: string;
  if (feedFile) xml = readFileSync(feedFile, "utf-8");
  else {
    const response = await env.fetchFeedXml();
    if (response.status !== 200) {
      error(`The Medium feed answered ${response.status}, not 200. Nothing was added.`);
      return 1;
    }
    xml = response.text;
  }
  const feed = parseFeed(xml);
  if (feed.length === 0) {
    error("The Medium feed has no posts (or its shape changed). Nothing was added.");
    return 1;
  }

  const articlesPath = join(contentDir, "articles.json");
  const notesPath = join(contentDir, "article-notes.json");
  const themesPath = join(contentDir, "article-themes.json");
  const corpus = readJson<Article[]>(articlesPath, []);
  const notes = readJson<Notes>(notesPath, {});
  const themes = readJson<Themes>(themesPath, { themes: [], assignments: {}, reviewed: {}, themesReviewed: false });

  // The real drafter needs an API key, so make it only on first use: a feed with nothing new never asks for one.
  let drafter: Drafter | undefined;
  const lazy = <K extends keyof Drafter>(name: K) =>
    ((...args: unknown[]) => ((drafter ??= env.makeDrafter())[name] as (...a: unknown[]) => unknown)(...args)) as Drafter[K];
  const lazyDrafter: Drafter = {
    note: lazy("note"),
    sections: lazy("sections"),
    theme: lazy("theme"),
    // One article's drafting as a unit (a trace per article): make the drafter on first use, like the three above.
    around: <T,>(slug: string, run: () => Promise<T>): Promise<T> => {
      drafter ??= env.makeDrafter();
      return drafter.around ? drafter.around(slug, run) : run();
    },
  };

  let result;
  try {
    result = await syncArticles({ feed, corpus, notes, themes, drafter: lazyDrafter, pretendNew });
  } catch (err) {
    if (isBudgetError(err)) {
      log(BUDGET_MESSAGE);
      status("budget_exhausted");
      return 0;
    }
    error(err instanceof Error ? err.message : String(err));
    return 1;
  }

  for (const s of result.skipped) log(`  skipped: ${s.title} (${s.reason})`);
  if (result.added.length === 0) {
    log("Nothing new in the feed.");
    status("nothing_new");
    return 0;
  }

  mkdirSync(join(contentDir, "feed-posts"), { recursive: true });
  writeFileSync(articlesPath, JSON.stringify(result.corpus, null, 2) + "\n");
  writeFileSync(join(contentDir, "articles-meta.json"), JSON.stringify({ count: result.corpus.length }, null, 2) + "\n");
  writeFileSync(notesPath, JSON.stringify(sortKeys(result.notes), null, 2) + "\n");
  writeFileSync(
    themesPath,
    JSON.stringify({ ...result.themes, assignments: sortRecord(result.themes.assignments), reviewed: sortRecord(result.themes.reviewed) }, null, 2) + "\n"
  );
  for (const [slug, post] of Object.entries(result.feedFiles)) {
    writeFileSync(join(contentDir, "feed-posts", `${slug}.json`), JSON.stringify(post, null, 2) + "\n");
  }

  if (summaryPath) writeFileSync(summaryPath, prSummary(result, result.themes));
  if (titlePath) {
    const rest = result.added.length - 1;
    writeFileSync(titlePath, `New article: ${result.added[0].title}${rest > 0 ? ` and ${rest} more` : ""}\n`);
  }
  status("added");
  for (const a of result.added) log(`Added: ${a.title}`);
  return 0;
}
