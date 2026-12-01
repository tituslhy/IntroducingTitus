import { droppedSlugs, mergeSources, type Parsed } from "./parse";

// Pure functions only: fixtures are built in memory, nothing touches the network or the disk.

/** A stable 12-hex-digit stand-in for Medium's post id, derived from the slug (unique per slug in these fixtures). */
function idFor(slug: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (const ch of slug) {
    h1 = Math.imul(h1 ^ ch.charCodeAt(0), 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ ch.charCodeAt(0), 0x5bd1e995) >>> 0;
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0").slice(0, 4);
}

/**
 * A minimal Parsed fixture. Only slug, title and url matter to these functions. The url is the realistic
 * https://medium.com/@tituslhy/<slug>-<id> form, so postId(url) gives the id that mergeSources clashes on.
 */
const post = (slug: string, title = `Title for ${slug}`, id = idFor(slug)): Parsed =>
  ({ slug, title, url: `https://medium.com/@tituslhy/${slug}-${id}` }) as Parsed;

describe("mergeSources", () => {
  it("keeps the export's copy when a feed post has the same slug", () => {
    const exported = [post("same-slug", "Export title")];
    const feed = [post("same-slug", "Feed title")];

    const { parsed, feedDuplicates } = mergeSources(exported, feed);

    expect(parsed).toHaveLength(1);
    expect(parsed[0].title).toBe("Export title");
    expect(feedDuplicates).toBe(1);
  });

  it("appends only new feed posts after the exported posts, in feed order, and counts the clash", () => {
    const exported = [post("export-a"), post("export-b"), post("export-c")];
    const feed = [post("feed-new-1"), post("export-b", "Clashing feed title"), post("feed-new-2")];

    const { parsed, feedDuplicates } = mergeSources(exported, feed);

    expect(parsed.map((p) => p.slug)).toEqual(["export-a", "export-b", "export-c", "feed-new-1", "feed-new-2"]);
    expect(parsed).toHaveLength(exported.length + 2);
    expect(parsed[1].title).toBe("Title for export-b");
    expect(feedDuplicates).toBe(1);
  });

  it("returns exactly the exported posts and 0 duplicates when the feed is empty", () => {
    const exported = [post("export-a"), post("export-b")];

    const { parsed, feedDuplicates } = mergeSources(exported, []);

    expect(parsed).toEqual(exported);
    expect(feedDuplicates).toBe(0);
  });

  it("keeps only the first copy of a slug repeated in the feed and counts the second as a duplicate", () => {
    const exported = [post("export-a")];
    const feed = [post("feed-dup", "First copy"), post("feed-dup", "Second copy")];

    const { parsed, feedDuplicates } = mergeSources(exported, feed);

    expect(parsed.map((p) => p.slug)).toEqual(["export-a", "feed-dup"]);
    expect(parsed[1].title).toBe("First copy");
    expect(feedDuplicates).toBe(1);
  });

  it("does not mutate its inputs", () => {
    const exported = [post("export-a")];
    const feed = [post("export-a", "Clash"), post("feed-new")];
    const exportedBefore = [...exported];
    const feedBefore = [...feed];

    mergeSources(exported, feed);

    expect(exported).toEqual(exportedBefore);
    expect(feed).toEqual(feedBefore);
    expect(exported).toHaveLength(1);
    expect(feed).toHaveLength(2);
  });
  it("clashes by post id: a feed post with the same id under a new slug is the export's article, not a new one", () => {
    // Medium changes the slug when a title is edited after publishing; the id stays.
    const id = "0123456789ab";
    const exported = [post("old-title-slug", "Export title", id)];
    const feed = [post("new-title-slug", "Feed title", id)];

    const { parsed, feedDuplicates } = mergeSources(exported, feed);

    expect(parsed).toHaveLength(1);
    expect(parsed[0].slug).toBe("old-title-slug");
    expect(parsed[0].title).toBe("Export title");
    expect(feedDuplicates).toBe(1);
  });

  it("keeps only the first feed copy of an id repeated in the feed, even when its slug changed", () => {
    const exported = [post("export-a")];
    const feed = [post("feed-title-v1", "First copy", "fedcba987654"), post("feed-title-v2", "Second copy", "fedcba987654")];

    const { parsed, feedDuplicates } = mergeSources(exported, feed);

    expect(parsed.map((p) => p.title)).toEqual(["Title for export-a", "First copy"]);
    expect(feedDuplicates).toBe(1);
  });
});

describe("droppedSlugs", () => {
  it("returns exactly the slugs missing from next, in current's order", () => {
    const current = [{ slug: "a" }, { slug: "b" }, { slug: "c" }, { slug: "d" }];
    const next = [{ slug: "b" }, { slug: "d" }];

    expect(droppedSlugs(current, next)).toEqual(["a", "c"]);
  });

  it("returns [] when no slugs are missing", () => {
    const current = [{ slug: "a" }, { slug: "b" }];
    const next = [{ slug: "b" }, { slug: "a" }];

    expect(droppedSlugs(current, next)).toEqual([]);
  });

  it("ignores slugs that only appear in next", () => {
    const current = [{ slug: "a" }];
    const next = [{ slug: "a" }, { slug: "new-1" }, { slug: "new-2" }];

    expect(droppedSlugs(current, next)).toEqual([]);
  });

  it("returns every current slug, in order, when next is empty", () => {
    const current = [{ slug: "x" }, { slug: "y" }, { slug: "z" }];

    expect(droppedSlugs(current, [])).toEqual(["x", "y", "z"]);
  });

  it("returns [] when both lists are empty", () => {
    expect(droppedSlugs([], [])).toEqual([]);
  });
});
