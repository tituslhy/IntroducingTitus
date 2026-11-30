import themesFile from "@/content/article-themes.json";
import { ARTICLES, type Article } from "@/lib/articles";
import { memoSections, normalizeHeading } from "@/lib/article-sections";
import { articleIdOf, mediumPostId, publishedDate } from "@/lib/citation-ledger";
import { MAX_CURSOR_ENTRIES, MAX_TOPIC_CHARS, decodeCursor, encodeCursor, type CursorEntry } from "@/lib/mcp-cursor";
import { MAX_TOPICS, PAGE_SIZE } from "@/lib/search-config";
import { mergeByTopic } from "@/lib/writing-merge";
import { searchMyWriting, type SearchTrace } from "@/lib/writing-search";
import { newestFirst, type Themes } from "@/lib/writing-tree";

// ---------------------------------------------------------------------------
// The tool logic behind the MCP server (app/api/mcp/route.ts): search, read
// and browse my Medium articles. No Next.js or MCP imports, and every input
// injectable, so it tests without a server. SERVER ONLY (imports every article).
//
// Ranking is Ask Titus's: searchMyWriting and mergeByTopic, unchanged. Jev
// ranks everything that passes; this hands it over three at a time, and the
// rest travels in a cursor so later pages never ask Jev again.
//
// Nothing here logs. A caller's topics and cursors can carry private context.
// ---------------------------------------------------------------------------

/** The route turns this into an MCP tool error (isError: true). */
export type McpError = { error: string };
export type SectionRef = { key: string; heading: string };
export type ArticleCard = {
  id: string;
  title: string;
  url: string;
  published: string;
  coAuthors?: string[];
  summary: string;
  keywords: string[];
  outline: string[];
  sections: SectionRef[];
  sectionNotes?: Record<string, string>;
  topic: string;
  relevance: number;
  score: number | null;
};
export type SearchPage = { articles: ArticleCard[]; remaining: number; cursor?: string; note?: string };
export type SearchDeps = {
  search?: typeof searchMyWriting;
  catalog?: readonly Article[];
  /** Called with each topic's trace (counts and timings only, no text) so the route can log the fallback. */
  onTrace?: (trace: SearchTrace) => void;
  signal?: AbortSignal;
};

export const SEARCH_UNAVAILABLE = "Search is unavailable right now; try browse_writing.";
export const NOTHING_FOUND = "No article of mine covers this.";
export const BAD_CURSOR = "That cursor isn't valid; run a new search.";
export const NO_MORE = "No more results for this search.";
export const UNKNOWN_ARTICLE = "No article with that id; use search_writing or browse_writing to find one.";

// ---------------------------------------------------------------------------
// Looking articles up. Id everywhere = the 12-char Medium post id, or the slug
// for an article without one (as the library tree does).
// ---------------------------------------------------------------------------

const idOf = (a: Article) => mediumPostId(a.url) ?? a.slug;
const round3 = (n: number) => Math.round(n * 1000) / 1000;

type Index = { byId: Map<string, Article>; bySlug: Map<string, Article> };
const indexes = new WeakMap<readonly Article[], Index>();

function indexOf(catalog: readonly Article[]): Index {
  let index = indexes.get(catalog);
  if (!index) {
    index = { byId: new Map(), bySlug: new Map() };
    for (const a of catalog) {
      if (!index.byId.has(idOf(a))) index.byId.set(idOf(a), a);
      index.bySlug.set(a.slug, a);
    }
    indexes.set(catalog, index);
  }
  return index;
}

// ---------------------------------------------------------------------------
// search_writing
// ---------------------------------------------------------------------------

/**
 * The validated topics, or null. Like Ask Titus's parseSearchWritingArgs: trimmed, blanks dropped, deduped
 * case-insensitively (first spelling kept), each cut to 300 characters; 0 or more than 3 left, or anything
 * that isn't an array of strings → null.
 */
export function parseTopics(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || !raw.every((t) => typeof t === "string")) return null;
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const t of raw as string[]) {
    const topic = t.trim().slice(0, MAX_TOPIC_CHARS);
    const key = topic.toLowerCase();
    if (!topic || seen.has(key)) continue;
    seen.add(key);
    cleaned.push(topic);
  }
  return cleaned.length >= 1 && cleaned.length <= MAX_TOPICS ? cleaned : null;
}

function sectionRefs(a: Article): SectionRef[] {
  return memoSections(a.slug, a.body).map((s) => ({ key: s.key, heading: s.heading ?? s.key }));
}

/** An article's search card. No body: the caller reads with read_article. */
function cardOf(a: Article, topic: string, relevance: number, score: number | null): ArticleCard {
  return {
    id: idOf(a),
    title: a.title,
    url: a.url,
    published: publishedDate(a.publishedAt),
    ...(a.coAuthors?.length && { coAuthors: a.coAuthors }),
    summary: a.summary,
    keywords: a.keywords,
    outline: a.outline,
    sections: sectionRefs(a),
    ...(a.sectionNotes && Object.keys(a.sectionNotes).length > 0 && { sectionNotes: a.sectionNotes }),
    topic,
    relevance: round3(relevance),
    score: score === null ? null : round3(score),
  };
}

/** The first page of `entries` as cards, plus a cursor for the rest. Entries whose article is gone are skipped. */
function pageOf(entries: CursorEntry[], catalog: readonly Article[]): SearchPage {
  const { byId } = indexOf(catalog);
  const rest = entries.slice(PAGE_SIZE, PAGE_SIZE + MAX_CURSOR_ENTRIES);
  const articles = entries
    .slice(0, PAGE_SIZE)
    .flatMap((e) => {
      const a = byId.get(e.id);
      return a ? [cardOf(a, e.topic, e.relevance, e.score)] : [];
    });
  const cursor = encodeCursor(rest);
  return { articles, remaining: rest.length, ...(cursor && { cursor }) };
}

/**
 * A new search: one Jev search per topic, in parallel, merged round-robin (Ask Titus's mergeByTopic). Returns
 * the first three articles, and a cursor for the rest. A search that failed (Jev down) is an error, never
 * "nothing found": an outage must not read as "I haven't written about it".
 */
export async function searchWritingPage(topics: string[], deps: SearchDeps = {}): Promise<SearchPage | McpError> {
  const search = deps.search ?? searchMyWriting;
  const catalog = deps.catalog ?? ARTICLES;
  let unavailable = false;
  const runs = await Promise.all(
    topics.map(async (topic) => {
      try {
        const found = await search(topic, {
          signal: deps.signal,
          ...(deps.catalog && { catalog: deps.catalog }),
          onTrace: (trace) => {
            if (trace.fallback === "stage1_failed") unavailable = true;
            deps.onTrace?.(trace);
          },
        });
        return { topic, found };
      } catch {
        unavailable = true;
        return { topic, found: [] };
      }
    })
  );

  const merged = mergeByTopic(runs);
  if (merged.length === 0) {
    if (unavailable) return { error: SEARCH_UNAVAILABLE };
    return { articles: [], remaining: 0, note: NOTHING_FOUND };
  }
  const { byId } = indexOf(catalog);
  const entries: CursorEntry[] = merged.flatMap((a) => {
    const id = mediumPostId(a.url) ?? a.slug;
    return byId.has(id) ? [{ id, topic: a.topics[0], relevance: a.relevance, score: a.score }] : [];
  });
  // Every hit was missing from the catalog (a corpus mismatch): say so rather than return a bare empty page.
  if (entries.length === 0) return { articles: [], remaining: 0, note: NOTHING_FOUND };
  return pageOf(entries, catalog);
}

/** The next page of a search, from its cursor alone: never calls Jev. A cursor that doesn't check out is an error. */
export function nextWritingPage(cursor: string, deps: { catalog?: readonly Article[] } = {}): SearchPage | McpError {
  const catalog = deps.catalog ?? ARTICLES;
  const { byId } = indexOf(catalog);
  const entries = decodeCursor(cursor, (id) => byId.has(id));
  if (entries === null) return { error: BAD_CURSOR };
  if (entries.length === 0) return { articles: [], remaining: 0, note: NO_MORE };
  return pageOf(entries, catalog);
}

// ---------------------------------------------------------------------------
// read_article
// ---------------------------------------------------------------------------

/** Caps what a caller may send as an id or URL; a real one is under 200 characters. */
const MAX_ID_INPUT = 500;
/** A repeated heading's " (2)" suffix. Anchored on the parenthesis, with no leading whitespace in the pattern: no backtracking. */
const SUFFIX = /\(\d+\)$/;
const withoutSuffix = (s: string) => s.replace(SUFFIX, "").trimEnd();
const fold = (s: string) => normalizeHeading(s).toLowerCase();

export type ReadResult = {
  id: string;
  title: string;
  url: string;
  published: string;
  coAuthors?: string[];
  words: number;
  outline: string[];
  sections: SectionRef[];
  heading?: string;
  body: string;
};

/**
 * One article's full text, or just one section of it. `idOrUrl` is a Medium post id, a Medium URL or a slug.
 * `section` takes a key from `sections`; it is matched forgivingly: the exact key, then the same text after
 * normalizing (non-breaking spaces, case, spacing), then a key whose "(2)"-style suffix is the only difference.
 */
export function readArticle(idOrUrl: string, section?: string, catalog: readonly Article[] = ARTICLES): ReadResult | McpError {
  if (typeof idOrUrl !== "string" || idOrUrl.trim().length === 0 || idOrUrl.length > MAX_ID_INPUT) return { error: UNKNOWN_ARTICLE };
  const { byId, bySlug } = indexOf(catalog);
  const article = byId.get(articleIdOf(idOrUrl)) ?? bySlug.get(idOrUrl.trim().toLowerCase());
  if (!article) return { error: UNKNOWN_ARTICLE };

  const sections = sectionRefs(article);
  const head = {
    id: idOf(article),
    title: article.title,
    url: article.url,
    published: publishedDate(article.publishedAt),
    ...(article.coAuthors?.length && { coAuthors: article.coAuthors }),
    words: article.words,
    outline: article.outline,
    sections,
  };

  if (section === undefined || (typeof section === "string" && section.trim() === "")) return { ...head, body: article.body };
  if (typeof section !== "string") return { error: "section must be text: pass a key from sections." };

  const parts = memoSections(article.slug, article.body);
  const wanted = fold(section);
  const hit =
    parts.find((s) => s.key === section) ??
    parts.find((s) => fold(s.key) === wanted) ??
    // Only for a name without its own "(n)": asking for "Setup (3)" must not quietly return the first "Setup".
    (SUFFIX.test(wanted) ? undefined : parts.find((s) => fold(withoutSuffix(s.key)) === wanted));
  if (!hit) {
    const keys = sections.slice(0, 20).map((s) => s.key);
    return { error: `That article has no section with that name. Pass one of these keys: ${keys.join(" | ")}` };
  }
  return { ...head, heading: hit.heading ?? hit.key, body: hit.body };
}

// ---------------------------------------------------------------------------
// browse_writing
// ---------------------------------------------------------------------------

export type BrowseResult = {
  themes: {
    id: string;
    name: string;
    description: string;
    articles: { id: string; title: string; published: string; summary: string }[];
  }[];
};

/** My themes in file order (empty ones skipped), each with its articles newest first: the library tree Ask Titus reads. */
export function browseWriting(catalog: readonly Article[] = ARTICLES, themes: Themes = themesFile as Themes): BrowseResult {
  const out: BrowseResult["themes"] = [];
  for (const theme of themes.themes) {
    const members = catalog.filter((a) => themes.assignments[a.slug]?.includes(theme.id)).sort(newestFirst);
    if (members.length === 0) continue;
    out.push({
      id: theme.id,
      name: theme.name,
      description: theme.description,
      articles: members.map((a) => ({ id: idOf(a), title: a.title, published: publishedDate(a.publishedAt), summary: a.summary })),
    });
  }
  return { themes: out };
}
