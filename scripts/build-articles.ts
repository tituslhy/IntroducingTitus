/**
 * Builds the copilot's article corpus from my Medium export.
 *
 *   npm run articles:build                      # reads resources/medium-export.zip
 *   npm run articles:build -- path/to/export    # a zip, or an unzipped folder
 *   npm run articles:build -- --no-draft        # don't draft missing notes with an LLM
 *   npm run articles:build -- --allow-unreviewed  # local experiments only, never to ship
 *   npm run articles:build -- --retheme         # redraft the themes from scratch (all unreviewed again)
 *   npm run articles:build -- --allow-drop      # let the build drop articles the sources no longer have
 *   npm run articles:build -- --redraft         # draft every summary and section note again (summaries unreviewed again; keywords kept)
 *   npm run articles:build -- --redraft=slug,slug  # the same, for those articles only
 *
 * Writes:
 *   content/articles.json       the corpus (server-only; imported by lib/articles.ts),
 *                               with each article's cover picture (lib/article-cover.ts)
 *   content/articles-meta.json  { count } — the page's article count (lib/content.ts)
 *   content/article-notes.json  slug → { summary, keywords, reviewed, sections? }: the
 *                               retrieval index. Merged, never overwritten:
 *                               missing entries are drafted with reviewed:false,
 *                               and the corpus is not written until every
 *                               entry is reviewed:true (by me). `reviewed`
 *                               covers summary + keywords only; `sections`
 *                               (a note per section, longer for longer sections,
 *                               drafted for every article missing them) is not review-gated.
 *   content/article-themes.json { themes, assignments, reviewed, themesReviewed }:
 *                               the library tree (lib/writing-tree.ts). Drafted
 *                               once (or with --retheme); new articles are
 *                               assigned to the existing themes. Review-gated
 *                               like the notes.
 *
 * Joint articles (published under a co-author's byline) aren't in my export's
 * posts, only in its "Joint articles" list. Save each one's page from the
 * browser (File → Save Page As → "Webpage, HTML Only") into
 * resources/joint-articles/; the script parses those snapshots and warns about
 * any listed joint article without one. Medium blocks scripted fetches.
 *
 * New posts arrive by themselves: a daily GitHub Action (.github/workflows/articles-sync.yml,
 * `npm run articles:sync`) reads my Medium feed and opens a PR; merging it approves the drafted
 * notes. Each feed post is saved in content/feed-posts/<slug>.json, and this build reads those as a
 * third source (the export wins on a slug clash), so a rebuild from an older zip never drops one.
 * The feed only carries the latest ~10 posts, so the export zip remains the full refresh: re-run
 * this after downloading a new one (edits to old posts, member-only posts, joint articles).
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import OpenAI from "openai";
import { splitSections } from "../lib/article-sections";
import type { Article } from "../lib/articles";
import { TREE_MAX_CHARS } from "../lib/search-config";
import { mergeSectionNotes, missingSectionKeys } from "../lib/section-notes";
import { renderWritingTree, themesProblems, type Themes } from "../lib/writing-tree";
import {
  assignThemes,
  draftNote,
  draftSectionNotes,
  draftThemes,
  sortKeys,
  sortRecord,
  type Notes,
} from "./articles/draft";
import { parseFeedPost, type FeedPost } from "./articles/feed";
import { droppedSlugs, mergeSources, parsePost, parseSavedPage, postId, type Parsed } from "./articles/parse";

const ROOT = process.cwd();
const DEFAULT_ZIP = join(ROOT, "resources", "medium-export.zip");
const EXTRACT_DIR = join(ROOT, "resources", "medium-export");
const CONTENT = join(ROOT, "content");
const ARTICLES_OUT = join(CONTENT, "articles.json");
const META_OUT = join(CONTENT, "articles-meta.json");
const NOTES_PATH = join(CONTENT, "article-notes.json");
const THEMES_PATH = join(CONTENT, "article-themes.json");
const JOINT_DIR = join(ROOT, "resources", "joint-articles");
const FEED_DIR = join(CONTENT, "feed-posts");
const UNZIP = "/usr/bin/unzip";

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const inputPath = args.find((a) => !a.startsWith("--"));
// --redraft: every article; --redraft=a,b: those slugs. Redrafts replace what's there instead of filling gaps.
const redraftArg = args.find((a) => a === "--redraft" || a.startsWith("--redraft="));
const redraftSlugs = redraftArg?.startsWith("--redraft=")
  ? new Set(redraftArg.slice("--redraft=".length).split(",").map((s) => s.trim()).filter(Boolean))
  : null;
const redraft = (slug: string) => redraftArg !== undefined && (redraftSlugs === null || redraftSlugs.has(slug));

// ---------------------------------------------------------------------------
// Locate posts/
// ---------------------------------------------------------------------------

function findPostsDir(dir: string, depth = 0): string | null {
  if (basename(dir) === "posts") return dir;
  if (depth > 3) return null;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "__MACOSX") continue;
    const found = findPostsDir(join(dir, entry.name), depth + 1);
    if (found) return found;
  }
  return null;
}

function locatePosts(): string {
  let source = inputPath ? resolve(inputPath) : existsSync(DEFAULT_ZIP) ? DEFAULT_ZIP : EXTRACT_DIR;
  if (!existsSync(source)) {
    fail(`No Medium export found. Put the zip at ${DEFAULT_ZIP} (or pass a path).`);
  }
  if (statSync(source).isFile()) {
    if (!source.endsWith(".zip")) fail(`Expected a .zip or a folder, got ${source}`);
    mkdirSync(EXTRACT_DIR, { recursive: true });
    // System unzip by absolute path (macOS/Linux), never resolved through PATH:
    // no zip dependency for a script I run by hand, and nothing on PATH can stand in for it.
    if (!existsSync(UNZIP)) fail(`${UNZIP} not found. Unzip the export into resources/ yourself and pass the folder.`);
    execFileSync(UNZIP, ["-q", "-o", source, "-d", EXTRACT_DIR], { stdio: "inherit" });
    source = EXTRACT_DIR;
  }
  const posts = findPostsDir(source);
  if (!posts) fail(`No posts/ folder inside ${source}`);
  return posts;
}

/** Medium post ids (the trailing hex in a story URL) listed in the export's "Joint articles" list(s). */
function listedJointIds(exportRoot: string): Set<string> {
  const listsDir = join(exportRoot, "lists");
  const ids = new Set<string>();
  if (!existsSync(listsDir)) return ids;
  for (const file of readdirSync(listsDir).filter((f) => /^joint/i.test(f) && f.endsWith(".html"))) {
    const html = readFileSync(join(listsDir, file), "utf-8");
    for (const m of html.matchAll(/href="https:\/\/medium\.com\/p\/([0-9a-f]+)"/g)) ids.add(m[1]);
  }
  return ids;
}

const saveNotes = (notes: Notes) => writeFileSync(NOTES_PATH, JSON.stringify(sortKeys(notes), null, 2) + "\n");

// ---------------------------------------------------------------------------
// Themes: the library tree the copilot reasons over for abstract questions
// ---------------------------------------------------------------------------

/** How many problems the build prints before summarising the rest. */
const MAX_PROBLEMS_SHOWN = 15;

const saveThemes = (t: Themes) =>
  writeFileSync(
    THEMES_PATH,
    JSON.stringify({ ...t, assignments: sortRecord(t.assignments), reviewed: sortRecord(t.reviewed) }, null, 2) + "\n"
  );

const EMPTY_THEMES: Themes = { themes: [], assignments: {}, reviewed: {}, themesReviewed: false };

// ---------------------------------------------------------------------------

function fail(message: string): never {
  console.error(`✗ ${message}`);
  process.exit(1);
}

async function main() {
  const postsDir = locatePosts();
  const files = readdirSync(postsDir).filter((f) => f.endsWith(".html")).sort();
  const skipped: Record<string, string[]> = {};
  let parsed: Parsed[] = [];
  for (const file of files) {
    const result = parsePost(file, readFileSync(join(postsDir, file), "utf-8"));
    if ("skip" in result) (skipped[result.skip] ??= []).push(file);
    else parsed.push(result);
  }

  // Joint articles: saved pages under resources/joint-articles/.
  const jointFiles = existsSync(JOINT_DIR) ? readdirSync(JOINT_DIR).filter((f) => f.endsWith(".html")).sort() : [];
  let jointCount = 0;
  for (const file of jointFiles) {
    const result = parseSavedPage(readFileSync(join(JOINT_DIR, file), "utf-8"));
    if ("skip" in result) {
      (skipped[`joint article: ${result.skip}`] ??= []).push(file);
      continue;
    }
    parsed.push(result);
    jointCount++;
  }
  const listed = listedJointIds(dirname(postsDir));
  const saved = new Set(parsed.filter((a) => a.coAuthors).map((a) => postId(a.url)));
  const unsaved = [...listed].filter((id) => !saved.has(id));

  const seen = new Set<string>();
  for (const a of parsed) {
    if (seen.has(a.slug)) fail(`Duplicate slug ${a.slug}`);
    seen.add(a.slug);
  }

  // Feed posts (content/feed-posts/*.json, saved by `npm run articles:sync`): a third source.
  // The export wins on a slug clash, so a full rebuild never drops a post the feed added.
  const exportedCount = parsed.length - jointCount;
  const feedFiles = existsSync(FEED_DIR) ? readdirSync(FEED_DIR).filter((f) => f.endsWith(".json")).sort() : [];
  const feedParsed: Parsed[] = [];
  for (const file of feedFiles) {
    const result = parseFeedPost(JSON.parse(readFileSync(join(FEED_DIR, file), "utf-8")) as FeedPost);
    if ("skip" in result) (skipped[`feed post: ${result.skip}`] ??= []).push(file);
    else feedParsed.push(result);
  }
  const merged = mergeSources(parsed, feedParsed);
  parsed = merged.parsed;
  for (const a of parsed) seen.add(a.slug);

  console.log(`${files.length} files in ${postsDir}`);
  console.log(`  ${exportedCount} articles from the export, ${jointCount} joint, ${feedParsed.length - merged.feedDuplicates} from the feed`);
  if (merged.feedDuplicates) console.log(`  ${merged.feedDuplicates} feed post(s) already in the export`);
  if (unsaved.length) {
    console.warn(`  ${unsaved.length} joint article(s) in my "Joint articles" list have no saved page in resources/joint-articles/:`);
    for (const id of unsaved) console.warn(`    https://medium.com/p/${id}  (open it, Save Page As → "Webpage, HTML Only")`);
  }
  for (const [reason, list] of Object.entries(skipped)) console.log(`  ${list.length} skipped: ${reason}`);

  // Merge notes: never overwrite an existing entry, unless --redraft names it.
  const notes: Notes = existsSync(NOTES_PATH) ? JSON.parse(readFileSync(NOTES_PATH, "utf-8")) : {};
  if (redraftArg !== undefined && flags.has("--no-draft")) fail("--redraft and --no-draft contradict each other.");
  if (redraftSlugs) {
    const unknown = [...redraftSlugs].filter((slug) => !seen.has(slug));
    if (unknown.length) fail(`--redraft names article(s) the sources don't have: ${unknown.join(", ")}`);
  }
  const missing = parsed.filter((a) => !notes[a.slug] || redraft(a.slug));
  if (missing.length > 0 && !flags.has("--no-draft")) {
    if (!process.env.OPENAI_API_KEY) fail("OPENAI_API_KEY is needed to draft notes (or pass --no-draft).");
    const openai = new OpenAI();
    for (const [i, a] of missing.entries()) {
      const old = notes[a.slug];
      process.stdout.write(`  ${old ? "redrafting" : "drafting"} note ${i + 1}/${missing.length}: ${a.title}\n`);
      const drafted = await draftNote(openai, a);
      // A redraft replaces the summary and sends it back for review; the reviewed keywords and section notes stay.
      notes[a.slug] = old ? { ...old, summary: drafted.summary, reviewed: false } : drafted;
      saveNotes(notes); // keep partial progress
    }
  }
  saveNotes(notes);

  // Section notes: drafted for every article with sections that lack one (new
  // articles, and the backfill of existing ones). Not review-gated, and never
  // a reason not to write the corpus: a failed draft is retried next build.
  const sectionsOf = new Map(parsed.map((a) => [a.slug, splitSections(a.body)]));
  const sectionKeysToDraft = (a: Parsed) =>
    redraft(a.slug) ? sectionsOf.get(a.slug)!.map((s) => s.key) : missingSectionKeys(sectionsOf.get(a.slug)!, notes[a.slug].sections);
  const needSections = parsed.filter((a) => notes[a.slug] && sectionKeysToDraft(a).length > 0);
  let sectionOpenai: OpenAI | null = null;
  if (needSections.length > 0 && !flags.has("--no-draft")) {
    if (!process.env.OPENAI_API_KEY) console.warn(`  ${needSections.length} article(s) lack section notes; OPENAI_API_KEY is not set, so skipping them.`);
    else sectionOpenai = new OpenAI();
  }
  let sectionFailures = 0;
  for (const a of parsed) {
    const note = notes[a.slug];
    if (!note) continue;
    const sections = sectionsOf.get(a.slug)!;
    const keys = sections.map((s) => s.key);
    const missingKeys = sectionKeysToDraft(a);
    let drafted: Record<string, string> = {};
    if (sectionOpenai && missingKeys.length > 0) {
      process.stdout.write(`  drafting section notes ${needSections.indexOf(a) + 1}/${needSections.length}: ${a.title}\n`);
      try {
        drafted = await draftSectionNotes(sectionOpenai, a, sections, missingKeys);
      } catch (err) {
        sectionFailures++;
        console.warn(`    section notes failed (${err instanceof Error ? err.message : String(err)}); will retry next build`);
      }
    }
    // A redraft's notes win, and the old ones fill any gap it left; otherwise the old ones win.
    const merged = redraft(a.slug) ? mergeSectionNotes(drafted, note.sections ?? {}, keys) : mergeSectionNotes(note.sections, drafted, keys);
    if (Object.keys(merged).length > 0) note.sections = merged;
    else delete note.sections;
    if (sectionOpenai && missingKeys.length > 0) saveNotes(notes); // keep partial progress
  }
  saveNotes(notes);
  if (sectionFailures) console.warn(`  ${sectionFailures} article(s) still lack some section notes; re-run to retry.`);

  const orphans = Object.keys(notes).filter((slug) => !seen.has(slug));
  if (orphans.length) console.warn(`  ${orphans.length} note(s) for articles no longer in the export: ${orphans.join(", ")}`);

  const articles: Article[] = parsed
    .filter((a) => notes[a.slug])
    .map(({ subtitle: _subtitle, ...a }) => {
      const { summary, keywords, sections } = notes[a.slug];
      return { ...a, summary, keywords, ...(sections ? { sectionNotes: sections } : {}) };
    })
    .sort((x, y) => y.publishedAt.localeCompare(x.publishedAt));

  // Themes: drafted from scratch when there's no file (or --retheme); otherwise
  // only articles without an assignment are filed under the existing themes.
  const themeInputs = articles.map(({ slug, title, summary, keywords }) => ({ slug, title, summary, keywords }));
  const retheme = flags.has("--retheme");
  // Missing fields (a hand-edited file) fall back to empty, so the gate reports them instead of crashing.
  let themes: Themes = {
    ...EMPTY_THEMES,
    ...(!retheme && existsSync(THEMES_PATH) ? (JSON.parse(readFileSync(THEMES_PATH, "utf-8")) as Partial<Themes>) : {}),
  };
  themes = { ...themes, themes: themes.themes ?? [], assignments: { ...(themes.assignments ?? {}) }, reviewed: { ...(themes.reviewed ?? {}) } };
  const fresh = themes.themes.length === 0;
  const unassigned = fresh ? [] : themeInputs.filter((a) => !(themes.assignments[a.slug]?.length > 0));
  if ((fresh || unassigned.length > 0) && articles.length > 0 && !flags.has("--no-draft")) {
    if (!process.env.OPENAI_API_KEY) fail("OPENAI_API_KEY is needed to draft themes (or pass --no-draft).");
    const openai = new OpenAI();
    if (fresh) {
      process.stdout.write(`  drafting themes for ${themeInputs.length} articles${retheme ? " (--retheme)" : ""}\n`);
      themes = await draftThemes(openai, themeInputs);
    } else {
      for (const [i, a] of unassigned.entries()) {
        process.stdout.write(`  filing ${i + 1}/${unassigned.length} under a theme: ${a.title}\n`);
        themes.assignments[a.slug] = await assignThemes(openai, a, themes.themes);
        themes.reviewed[a.slug] = false;
      }
    }
    saveThemes(themes);
  }
  const themeOrphans = Object.keys(themes.assignments).filter((slug) => !seen.has(slug));
  if (themeOrphans.length) console.warn(`  ${themeOrphans.length} theme assignment(s) for articles no longer in the export: ${themeOrphans.join(", ")}`);

  // Review gate: unreviewed notes or themes never ship.
  let blocked = false;
  const unready = parsed.filter((a) => !notes[a.slug] || notes[a.slug].reviewed !== true);
  if (unready.length > 0) {
    blocked = true;
    console.warn(`\n${unready.length} article(s) need review in content/article-notes.json (set "reviewed": true):`);
    for (const a of unready) console.warn(`  - ${a.slug}  (${a.title})`);
  }
  const problems = themesProblems(articles, themes);
  if (themes.themes.length === 0) {
    blocked = true;
    console.warn("\nNo themes in content/article-themes.json yet. Run without --no-draft to draft them (needs OPENAI_API_KEY).");
  } else if (problems.length > 0) {
    blocked = true;
    console.warn(
      `\n${problems.length} problem(s) in content/article-themes.json (fix assignments, set "reviewed" per article and "themesReviewed": true):`
    );
    for (const p of problems.slice(0, MAX_PROBLEMS_SHOWN)) console.warn(`  - ${p}`);
    if (problems.length > MAX_PROBLEMS_SHOWN) console.warn(`  …and ${problems.length - MAX_PROBLEMS_SHOWN} more`);
  }
  if (blocked) {
    if (!flags.has("--allow-unreviewed")) fail("Corpus not written. Review the notes and themes, then re-run.");
    console.warn("--allow-unreviewed: writing the corpus anyway. Don't ship this.");
  }

  // Never drop an article silently: a zip older than the corpus would otherwise remove what the feed added.
  const current: { slug: string }[] = existsSync(ARTICLES_OUT) ? JSON.parse(readFileSync(ARTICLES_OUT, "utf-8")) : [];
  const dropped = droppedSlugs(current, articles);
  if (dropped.length > 0) {
    const list = `would drop ${dropped.length} article(s): ${dropped.join(", ")}`;
    if (!flags.has("--allow-drop")) fail(`${list}. Is the zip older than the corpus? Pass --allow-drop to drop them.`);
    console.warn(`  --allow-drop: ${list}`);
  }

  const tree = renderWritingTree(articles, themes);
  if (tree.length > TREE_MAX_CHARS) {
    fail(`The library tree is ${tree.length} chars, over TREE_MAX_CHARS (${TREE_MAX_CHARS}). Shorten summaries or theme descriptions.`);
  }
  console.log(`  library tree: ${tree.length} chars across ${themes.themes.length} themes`);

  writeFileSync(ARTICLES_OUT, JSON.stringify(articles, null, 2) + "\n");
  writeFileSync(META_OUT, JSON.stringify({ count: articles.length }, null, 2) + "\n");
  console.log(`\n✓ Wrote ${articles.length} articles → content/articles.json, count → content/articles-meta.json`);
}

main().catch((err) => fail(err instanceof Error ? err.message : String(err)));
