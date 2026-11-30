/**
 * Medium's RSS feed (the 10 latest posts, each with its full HTML) → posts the sync can add.
 * The feed's HTML is shaped differently from the export's, so parseFeedPost() reshapes it
 * to match what scripts/articles/parse.ts gets from an export file.
 */
import { coverFromBody } from "../../lib/article-cover";
import { assemble, type Parsed } from "./parse";

export const FEED_URL = "https://medium.com/feed/@tituslhy";

export type FeedPost = {
  /** Medium's post id: the hex at the end of the item's guid (and of every story slug). */
  id: string;
  /** The corpus form, https://medium.com/@tituslhy/<slug>, with no query string. */
  url: string;
  title: string;
  /** ISO string from pubDate. */
  publishedAt: string;
  /** The raw content:encoded. */
  html: string;
};

const AUTHOR_URL = "https://medium.com/@tituslhy";

/** A field's text, with its CDATA wrapper (if any) removed. */
function fieldOf(item: string, tag: string): string | undefined {
  const match = item.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`));
  if (!match) return undefined;
  const cdata = match[1].match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/);
  return (cdata ? cdata[1] : match[1]).trim();
}

/** Items are read from `<item>` blocks; the feed is regular enough that no XML library is needed. */
export function parseFeed(xml: string): FeedPost[] {
  const posts: FeedPost[] = [];
  for (const [, item] of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const title = fieldOf(item, "title");
    const link = fieldOf(item, "link");
    const guid = fieldOf(item, "guid");
    const pubDate = fieldOf(item, "pubDate");
    const html = fieldOf(item, "content:encoded");
    const id = guid?.match(/\/p\/([0-9a-f]+)$/)?.[1];
    const slug = link ? new URL(link).pathname.split("/").filter(Boolean).pop() : undefined;
    const published = pubDate ? new Date(pubDate) : undefined;
    if (!title || !id || !slug || !published || Number.isNaN(published.getTime()) || html === undefined) continue;
    posts.push({ id, url: `${AUTHOR_URL}/${slug}`, title, publishedAt: published.toISOString(), html });
  }
  return posts;
}

/** A member-only post comes through as a snippet with a "Continue reading on Medium" link. */
export function isTruncated(post: FeedPost): boolean {
  return post.html.includes("medium-feed-snippet") || post.html.includes("Continue reading on Medium");
}

const LEADING_TITLE_AND_SUBTITLE = /^\s*(?:<h3[^>]*>[\s\S]*?<\/h3>\s*)?(<h4[^>]*>([\s\S]*?)<\/h4>)/;
const TRACKING_IMAGE = /<img[^>]*\/_\/stat\?[^>]*>/g;
const ORIGINALLY_PUBLISHED = /<hr>\s*<p>(?:(?!<p>)[\s\S])*?originally published in[\s\S]*?<\/p>\s*$/;

const stripTags = (html: string) => html.replace(/<[^<>]*>/g, "");

/**
 * A feed post → the same shape the build gets from an export file:
 * - the subtitle is the first element, an <h4>. The export keeps it in the body, after a divider, so it stays;
 * - a title repeated as an <h3> right before it (some posts) is dropped; the export drops the title;
 * - the tracking image and the "originally published in" footer are cut.
 */
export function parseFeedPost(post: FeedPost): Parsed | { skip: string } {
  if (isTruncated(post)) return { skip: "truncated (member-only?)" };

  let html = post.html.replace(TRACKING_IMAGE, "").replace(ORIGINALLY_PUBLISHED, "").trim();
  let subtitle = "";
  const lead = html.match(LEADING_TITLE_AND_SUBTITLE);
  if (lead) {
    subtitle = stripTags(lead[2]).trim();
    html = `<hr>${html.slice(lead[0].length - lead[1].length)}`;
  }

  return assemble(
    { url: post.url, title: post.title, publishedAt: post.publishedAt, subtitle, cover: coverFromBody(post.html) },
    html
  );
}
