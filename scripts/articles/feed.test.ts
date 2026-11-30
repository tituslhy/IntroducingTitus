import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FEED_URL, isTruncated, parseFeed, parseFeedPost, type FeedPost } from "./feed";
import { splitSections } from "../../lib/article-sections";
import type { Article } from "../../lib/articles";
import type { Parsed } from "./parse";

// Everything here runs on a saved copy of Medium's feed and on the article corpus. Nothing touches the network.
const FIXTURE_XML = readFileSync(join(__dirname, "fixtures", "medium-feed-2026-11-30.xml"), "utf8");
const CORPUS = JSON.parse(readFileSync(join(__dirname, "..", "..", "content", "articles.json"), "utf8")) as Article[];

const feedPosts: FeedPost[] = parseFeed(FIXTURE_XML);

/** Wraps a real feed post with different body HTML, keeping its id, url and title. */
const withHtml = (post: FeedPost, html: string): FeedPost => ({ ...post, html });

describe("FEED_URL", () => {
  it("points at the Medium feed for @tituslhy", () => {
    expect(FEED_URL).toBe("https://medium.com/feed/@tituslhy");
  });
});

describe("parseFeed", () => {
  it("reads all 10 posts from the saved feed", () => {
    expect(feedPosts).toHaveLength(10);
  });

  it("gives every post a hex id", () => {
    for (const post of feedPosts) {
      expect(post.id).toMatch(/^[0-9a-f]{8,}$/);
    }
  });

  it("gives every post a corpus-style url with no query string", () => {
    for (const post of feedPosts) {
      expect(post.url.startsWith("https://medium.com/@tituslhy/")).toBe(true);
      expect(post.url).not.toContain("?");
    }
  });
});

describe("parseFeedPost against the corpus", () => {
  // Each feed post must match the entry the Medium export already produced for the same article.
  it.each(feedPosts.map((post) => [post.id, post]))("matches the corpus entry for post %s", (id, post) => {
    const corpusEntry = CORPUS.find((article) => article.slug.endsWith(`-${id}`));
    expect(corpusEntry).toBeDefined();
    const corpus = corpusEntry as Article;

    const parsed = parseFeedPost(post as FeedPost);
    expect(parsed).not.toHaveProperty("skip");
    const p = parsed as Parsed;

    expect(p.slug).toBe(corpus.slug);
    expect(p.url).toBe(corpus.url);
    expect(p.title).toBe(corpus.title);
    expect(p.outline).toEqual(corpus.outline);
    expect(p.cover?.src).toBe(corpus.cover?.src);
    expect(splitSections(p.body).map((s) => s.key)).toEqual(splitSections(corpus.body).map((s) => s.key));

    // The feed's pubDate has whole seconds only; the corpus keeps milliseconds.
    expect(p.publishedAt.slice(0, 19)).toBe(corpus.publishedAt.slice(0, 19));

    expect(Math.abs(p.words - corpus.words) / corpus.words).toBeLessThanOrEqual(0.02);

    expect("publication" in p).toBe(false);
  });
});

describe("parseFeedPost skips", () => {
  it("skips a post whose html is the Medium snippet stub", () => {
    const post = withHtml(feedPosts[0], '<p class="medium-feed-snippet">snippet</p>');
    const result = parseFeedPost(post);
    expect(result).toHaveProperty("skip");
    expect((result as { skip: string }).skip).toMatch(/^truncated/);
  });

  it('skips a post whose html says "Continue reading on Medium"', () => {
    const post = withHtml(feedPosts[0], "<p>The first part of the story.</p><p>Continue reading on Medium</p>");
    const result = parseFeedPost(post);
    expect(result).toHaveProperty("skip");
    expect((result as { skip: string }).skip).toMatch(/^truncated/);
  });

  it("skips a post that is a couple of short paragraphs", () => {
    const post = withHtml(
      feedPosts[0],
      "<p>Thanks for reading, this was a quick note on a small change I made to the build.</p>" +
        "<p>Let me know what you think in the comments below.</p>",
    );
    const result = parseFeedPost(post);
    expect(result).toHaveProperty("skip");
    expect((result as { skip: string }).skip).toMatch(/^short/);
  });
});

describe("isTruncated", () => {
  it("is false for every real post in the saved feed", () => {
    expect(feedPosts.filter((post) => isTruncated(post)).map((post) => post.id)).toEqual([]);
  });
});
