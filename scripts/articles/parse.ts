/**
 * Medium HTML → article: shared by the full rebuild (scripts/build-articles.ts)
 * and the feed sync (scripts/sync-articles.ts). Pure parsing; no file I/O.
 */
import { createRequire } from "node:module";
import { basename, join } from "node:path";
import TurndownService from "turndown";
import { coverFromBody, coverFromOgImage, type Cover } from "../../lib/article-cover";
import type { Article } from "../../lib/articles";

// Turndown's own DOM (its bundled typings declare the wrong module name).
const { createDocument } = createRequire(join(process.cwd(), "package.json"))("@mixmark-io/domino") as {
  createDocument(html: string): Document;
};

/** Comments ("responses") export as posts too; anything shorter isn't an article. */
export const MIN_WORDS = 300;
const INTRO_CHARS = 800;

export type Parsed = Omit<Article, "summary" | "keywords"> & { subtitle: string };

function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(Number.parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

// "[^<>]" (not "[^>]") keeps an unclosed "<" from rescanning the rest of the string.
const stripTags = (html: string) => decodeEntities(html.replace(/<[^<>]*>/g, "")).replace(/\s+/g, " ").trim();

const turndown = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-" });
// Keep headings and code; drop images and embeds.
turndown.remove(["figure", "img", "iframe", "script", "style", "noscript", "video"]);
// Medium code blocks are <pre> without <code>, with <br> line breaks (converted below).
turndown.addRule("mediumPre", {
  filter: "pre",
  replacement: (_content, node) => {
    const el = node as HTMLElement;
    const lang = el.getAttribute("data-code-block-lang") ?? "";
    const code = (el.textContent ?? "").trimEnd();
    return `\n\n\`\`\`${lang}\n${code}\n\`\`\`\n\n`;
  },
});

/** Markdown → plain text for the outline and intro (the ranking inputs). */
const plainText = (md: string) =>
  md
    .replace(/\[([^[\]]*)\]\([^()]*\)/g, "$1") // [text](url) → text; brackets can't nest, so no rescans
    .replace(/\*\*|__|`/g, "")
    .replace(/\\([\\`*_{}[\]()#+\-.!])/g, "$1") // turndown's escapes
    .trim();

/** Drops Medium's ?source=… tracking parameters from links. */
const stripTracking = (md: string) =>
  md.replace(/(\]\(https?:\/\/[^)\s?]*)\?source=[^)\s]*/g, "$1");

/** "* * *", "---", "___": turndown's <hr>. Spaces removed first, so the pattern has nothing to backtrack over. */
const isSectionBreak = (line: string) => /^([*_-])\1{2,}$/.test(line.replace(/\s/g, ""));

/** Lines outside fenced code blocks. */
function proseLines(markdown: string): string[] {
  const out: string[] = [];
  let inFence = false;
  for (const line of markdown.split("\n")) {
    if (line.trimStart().startsWith("```")) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) out.push(line);
  }
  return out;
}

export type Meta = { url: string; title: string; publishedAt: string; subtitle: string; coAuthors?: string[]; cover?: Cover };

/** Shared by both sources: body HTML → Markdown, outline, intro, word count. */
export function assemble(meta: Meta, bodyHtml: string): Parsed | { skip: string } {
  const html = bodyHtml.replace(/<pre[\s\S]*?<\/pre>/g, (pre) => pre.replace(/<br\s*\/?>/g, "\n"));
  const body = stripTracking(turndown.turndown(html)).replace(/\n{3,}/g, "\n\n").trim();
  const prose = proseLines(body);
  const words = prose.join(" ").split(/\s+/).filter(Boolean).length;
  if (words < MIN_WORDS) return { skip: "short (response or stub)" };

  const outline = prose
    .map((l) => l.match(/^#{1,6}\s(.*)$/)?.[1]) // one \s, then .*: no overlap to backtrack over
    .filter((h): h is string => !!h)
    .map(plainText)
    .filter(Boolean);
  const introText = plainText(
    prose
      // Skip headings and section breaks (turndown writes <hr> as "* * *").
      .filter((l) => l.trim() && !/^#{1,6}\s/.test(l) && !isSectionBreak(l))
      .join(" ")
      .replace(/\s+/g, " ")
  );
  const intro = introText.length <= INTRO_CHARS ? introText : introText.slice(0, introText.lastIndexOf(" ", INTRO_CHARS)) + "…";

  const { hostname, pathname } = new URL(meta.url);
  const segments = pathname.split("/").filter(Boolean);
  const slug = segments[segments.length - 1];
  const publication =
    hostname !== "medium.com" ? hostname : segments.length > 1 && !segments[0].startsWith("@") ? segments[0] : undefined;

  return {
    slug,
    title: meta.title,
    url: meta.url,
    publishedAt: meta.publishedAt,
    ...(publication && { publication }),
    ...(meta.coAuthors?.length && { coAuthors: meta.coAuthors }),
    ...(meta.cover && { cover: meta.cover }),
    subtitle: meta.subtitle,
    outline,
    intro,
    body,
    words,
  };
}

/** A post from my Medium export (posts/*.html). */
export function parsePost(file: string, html: string): Parsed | { skip: string } {
  if (basename(file).startsWith("draft_")) return { skip: "draft" };
  const publishedAt = html.match(/<time[^>]*class="dt-published"[^>]*datetime="([^"]+)"/)?.[1];
  if (!publishedAt) return { skip: "draft" }; // unpublished posts carry no publish date

  const canonicalTag = html.match(/<a[^>]*class="p-canonical"[^>]*>/)?.[0];
  const url = canonicalTag?.match(/href="([^"]+)"/)?.[1];
  if (!url) return { skip: "no canonical url" };

  const titleHtml = html.match(/<h1[^>]*class="p-name"[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? html.match(/<title>([\s\S]*?)<\/title>/)?.[1];
  const title = titleHtml ? stripTags(titleHtml) : "";
  if (!title) return { skip: "no title" };

  const subtitleHtml = html.match(/<section[^>]*data-field="subtitle"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  const bodyHtml = html.match(/<section[^>]*data-field="body"[^>]*>([\s\S]*)<\/section>\s*<footer/)?.[1];
  if (!bodyHtml) return { skip: "no body" };

  return assemble(
    { url, title, publishedAt, subtitle: subtitleHtml ? stripTags(subtitleHtml) : "", cover: coverFromBody(bodyHtml) },
    // Medium repeats the title as the body's first heading.
    bodyHtml.replace(/<(h\d)[^>]*graf--title[^>]*>[\s\S]*?<\/\1>/, "")
  );
}

/**
 * A saved medium.com article page (a joint article). Body elements are the
 * ones Medium marks data-selectable-paragraph, plus code blocks; that leaves
 * out the byline, claps, subscribe box and footer.
 */
export function parseSavedPage(html: string): Parsed | { skip: string } {
  const doc = createDocument(html);
  const attr = (selector: string, name: string) => doc.querySelector(selector)?.getAttribute(name)?.trim() || undefined;
  const url = attr('link[rel="canonical"]', "href");
  const publishedAt = attr('meta[property="article:published_time"]', "content");
  const author = attr('meta[name="author"]', "content");
  const article = doc.querySelector("article");
  if (!url || !publishedAt || !article) return { skip: "not a Medium article page (no canonical url, date or <article>)" };

  const titleEl = article.querySelector('[data-testid="storyTitle"]') ?? article.querySelector("h1");
  const subtitleEl = article.querySelector(".pw-subtitle-paragraph");
  const title = titleEl?.textContent?.trim() || attr('meta[property="og:title"]', "content");
  if (!title) return { skip: "no title" };

  const seen = new Set<Element>();
  const blocks: string[] = [];
  for (const el of Array.from(article.querySelectorAll("[data-selectable-paragraph], pre"))) {
    if (el === titleEl || el === subtitleEl || el.tagName === "FIGCAPTION") continue;
    if (el.parentElement?.closest("pre, [data-selectable-paragraph]")) continue; // code lines inside a <pre>
    // List items keep their list.
    const block = el.tagName === "LI" && el.parentElement && /^(UL|OL)$/.test(el.parentElement.tagName) ? el.parentElement : el;
    if (seen.has(block)) continue;
    seen.add(block);
    blocks.push(block.outerHTML);
  }

  return assemble(
    {
      url,
      title,
      publishedAt,
      subtitle: subtitleEl?.textContent?.trim() ?? "",
      ...(author && !/titus/i.test(author) && { coAuthors: [author] }),
      cover: coverFromOgImage(attr('meta[property="og:image"]', "content")),
    },
    blocks.join("\n")
  );
}

export const postId = (url: string) => new URL(url).pathname.split("/").filter(Boolean).pop()?.split("-").pop() ?? "";

/**
 * Export + joint articles, then the feed posts the export doesn't have. Posts are matched by Medium post
 * id, not slug: Medium changes the slug when a title is edited after publishing. On a clash the export's
 * copy wins and the clash is counted (a post repeated within the feed counts too).
 */
export function mergeSources(exported: Parsed[], feed: Parsed[]): { parsed: Parsed[]; feedDuplicates: number } {
  const seen = new Set(exported.map((a) => postId(a.url)));
  const added: Parsed[] = [];
  let feedDuplicates = 0;
  for (const post of feed) {
    const id = postId(post.url);
    if (seen.has(id)) {
      feedDuplicates++;
      continue;
    }
    seen.add(id);
    added.push(post);
  }
  return { parsed: [...exported, ...added], feedDuplicates };
}

/** Slugs in the current corpus that the next one would lose, in the current corpus's order. */
export function droppedSlugs(current: { slug: string }[], next: { slug: string }[]): string[] {
  const kept = new Set(next.map((a) => a.slug));
  return current.map((a) => a.slug).filter((slug) => !kept.has(slug));
}
