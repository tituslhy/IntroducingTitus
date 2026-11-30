/**
 * The pure core of the feed sync: which feed posts the corpus lacks, drafted and
 * filed so merging the PR is the review. No file I/O and no network: the caller
 * passes the data and a Drafter (the real one calls OpenAI, tests pass a fake).
 */
import { splitSections, type Section } from "../../lib/article-sections";
import type { Article } from "../../lib/articles";
import { TREE_MAX_CHARS } from "../../lib/search-config";
import { mergeSectionNotes } from "../../lib/section-notes";
import { newestFirst, renderWritingTree, type Theme, type Themes } from "../../lib/writing-tree";
import type { Note, Notes, ThemeInput } from "./draft";
import { parseFeedPost, type FeedPost } from "./feed";
import { postId, type Parsed } from "./parse";

export type Drafter = {
  note(a: Parsed): Promise<Note>;
  sections(a: Parsed, sections: Section[], keys: string[]): Promise<Record<string, string>>;
  theme(a: ThemeInput, themes: Theme[]): Promise<string[]>;
  /** Optional: wraps one article's drafting (its three calls), e.g. so a trace shows one run per article. */
  around?<T>(slug: string, run: () => Promise<T>): Promise<T>;
};

export type SyncResult = {
  added: Article[];
  skipped: { title: string; reason: string }[];
  /** Existing + added, newest first. */
  corpus: Article[];
  notes: Notes;
  themes: Themes;
  /** The saved feed post of each added article, by slug (content/feed-posts/<slug>.json). */
  feedFiles: Record<string, FeedPost>;
};

export type SyncInput = {
  feed: FeedPost[];
  corpus: Article[];
  notes: Notes;
  themes: Themes;
  drafter: Drafter;
  /** Practice run: treat this existing article as new. */
  pretendNew?: string;
};

const SLUG_PATTERN = /^[a-z0-9-]+$/;

/** An OpenAI refusal for money (quota, billing or budget), as opposed to a bug or a rate limit. */
export function isBudgetError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as { status?: unknown; code?: unknown; error?: { code?: unknown }; message?: unknown };
  const code = e.code ?? e.error?.code;
  if (code === "insufficient_quota" || code === "billing_hard_limit_reached" || code === "budget_exceeded") return true;
  return typeof e.message === "string" && /exceeded your current quota|billing hard limit|budget.*exceeded/i.test(e.message);
}

function withoutSlug(input: SyncInput, slug: string): Pick<SyncInput, "corpus" | "notes" | "themes"> {
  const notes = { ...input.notes };
  delete notes[slug];
  const assignments = { ...input.themes.assignments };
  delete assignments[slug];
  const reviewed = { ...input.themes.reviewed };
  delete reviewed[slug];
  return {
    corpus: input.corpus.filter((a) => a.slug !== slug),
    notes,
    themes: { ...input.themes, assignments, reviewed },
  };
}

export async function syncArticles(input: SyncInput): Promise<SyncResult> {
  const { feed, drafter, pretendNew } = input;
  let { corpus, notes, themes } = input;
  // Never mutate the caller's data.
  corpus = [...corpus];
  notes = { ...notes };
  themes = { ...themes, assignments: { ...themes.assignments }, reviewed: { ...themes.reviewed } };

  if (pretendNew !== undefined) {
    if (!SLUG_PATTERN.test(pretendNew)) throw new Error(`--pretend-new "${pretendNew}" is not a slug (lowercase letters, digits and dashes).`);
    const article = corpus.find((a) => a.slug === pretendNew);
    if (!article) throw new Error(`--pretend-new: "${pretendNew}" is not in the corpus.`);
    if (!feed.some((p) => p.id === postId(article.url))) throw new Error(`--pretend-new: "${pretendNew}" is not in the feed.`);
    ({ corpus, notes, themes } = withoutSlug({ feed, corpus, notes, themes, drafter }, pretendNew));
  }

  const known = new Set(corpus.map((a) => postId(a.url)));
  const skipped: SyncResult["skipped"] = [];
  const fresh: { post: FeedPost; parsed: Parsed }[] = [];
  // The feed is newest first; draft oldest first so the notes read in publishing order.
  for (const post of [...feed].reverse()) {
    if (known.has(post.id)) continue;
    const parsed = parseFeedPost(post);
    if ("skip" in parsed) skipped.push({ title: post.title, reason: parsed.skip });
    else fresh.push({ post, parsed });
  }

  const added: Article[] = [];
  const feedFiles: Record<string, FeedPost> = {};
  for (const { post, parsed } of fresh) {
    const draftOne = async () => {
      const note = { ...(await drafter.note(parsed)), reviewed: true };
      const sections = splitSections(parsed.body);
      const keys = sections.map((s) => s.key);
      const drafted = keys.length > 0 ? await drafter.sections(parsed, sections, keys) : {};
      const sectionNotes = mergeSectionNotes(undefined, drafted, keys);
      if (Object.keys(sectionNotes).length > 0) note.sections = sectionNotes;
      else delete note.sections;

      const ids = await drafter.theme(
        { slug: parsed.slug, title: parsed.title, summary: note.summary, keywords: note.keywords },
        themes.themes
      );
      return { note, ids };
    };
    const { note, ids } = await (drafter.around ? drafter.around(parsed.slug, draftOne) : draftOne());
    const known = new Set(themes.themes.map((t) => t.id));
    if (!ids.some((id) => known.has(id))) throw new Error(`No valid theme for ${parsed.slug} (got ${JSON.stringify(ids)}).`);

    notes[parsed.slug] = note;
    themes.assignments[parsed.slug] = ids.filter((id) => known.has(id)).slice(0, 1);
    themes.reviewed[parsed.slug] = true;
    const { subtitle: _subtitle, ...rest } = parsed;
    added.push({ ...rest, summary: note.summary, keywords: note.keywords, ...(note.sections ? { sectionNotes: note.sections } : {}) });
    feedFiles[parsed.slug] = post;
  }

  const result = [...corpus, ...added].sort((x, y) => y.publishedAt.localeCompare(x.publishedAt) || newestFirst(x, y));
  const tree = renderWritingTree(result, themes);
  if (tree.length > TREE_MAX_CHARS) {
    throw new Error(`The library tree would be ${tree.length} chars, over TREE_MAX_CHARS (${TREE_MAX_CHARS}). Shorten summaries or theme descriptions.`);
  }
  return { added, skipped, corpus: result, notes, themes, feedFiles };
}

/** The PR body: what was drafted, so merging can be the review. */
export function prSummary(result: SyncResult, themes: Themes): string {
  const lines: string[] = [];
  for (const a of result.added) {
    const deskId = themes.assignments[a.slug]?.[0];
    const desk = themes.themes.find((t) => t.id === deskId)?.name ?? deskId ?? "(none)";
    lines.push(`### [${a.title}](${a.url})`);
    lines.push("");
    lines.push(`${a.publishedAt.slice(0, 10)} · ${a.words} words · desk: ${desk}`);
    lines.push("");
    lines.push(`**Summary:** ${a.summary}`);
    lines.push("");
    lines.push(`**Keywords:** ${a.keywords.join(", ")}`);
    const notes = Object.entries(a.sectionNotes ?? {});
    if (notes.length > 0) {
      lines.push("");
      lines.push("**Section notes:**");
      for (const [key, note] of notes) lines.push(`- ${key}: ${note}`);
    }
    lines.push("");
  }
  if (result.skipped.length > 0) {
    lines.push("### Skipped");
    lines.push("");
    for (const s of result.skipped) {
      lines.push(`- ${s.title}: ${s.reason}${s.reason.startsWith("truncated") ? " (add it from the export zip instead)" : ""}`);
    }
    lines.push("");
  }
  lines.push(
    "Merging approves these notes and the desk. To change one, edit `content/article-notes.json` or `content/article-themes.json` on this branch first."
  );
  return lines.join("\n") + "\n";
}
