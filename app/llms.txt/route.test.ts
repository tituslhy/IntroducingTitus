/**
 * @jest-environment node
 */
import themesFile from "@/content/article-themes.json";
import { ARTICLES, type Article } from "@/lib/articles";
import { SITE_URL } from "@/lib/content";
import { NAME, SIGN_OFF_TITLE, SITE_PAGES } from "@/lib/profile";
import type { Themes } from "@/lib/writing-tree";
import * as route from "./route";

const themes = themesFile as Themes;

async function fetchBody(): Promise<string> {
  return route.GET().text();
}

async function bodyLines(): Promise<string[]> {
  return (await fetchBody()).split("\n");
}

/** The lines between `## Articles` and `## Site`. */
function articleLines(lines: string[]): string[] {
  const start = lines.indexOf("## Articles");
  const end = lines.indexOf("## Site");
  return lines.slice(start + 1, end);
}

/** Matches `- [title](https://medium.com/...)`, where the title may carry escaped brackets. */
const ARTICLE_LINE = /^- \[((?:\\\[|\\\]|[^[\]])*)\]\((https:\/\/medium\.com\/[^\s)]+)\)$/;

describe("GET /llms.txt response", () => {
  it("is statically generated", () => {
    expect(route.dynamic).toBe("force-static");
  });

  it("responds 200 with plain text", async () => {
    const res = route.GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
  });
});

describe("GET /llms.txt header", () => {
  it("starts with the preferred name as the H1", async () => {
    const body = await fetchBody();
    expect(body.startsWith(`# ${NAME.preferred}\n`)).toBe(true);
    expect(NAME.preferred).toBe("Titus Lim");
  });

  it("puts a blockquote containing the sign-off title on the next non-blank line", async () => {
    const lines = await bodyLines();
    const next = lines.slice(1).find((l) => l.trim() !== "");
    expect(next).toBeDefined();
    expect(next!.startsWith(">")).toBe(true);
    expect(next).toContain(SIGN_OFF_TITLE);
  });
});

describe("GET /llms.txt keeps the MCP server out", () => {
  it("has no /api/mcp anywhere in the text", async () => {
    const body = await fetchBody();
    expect(body).not.toContain("/api/mcp");
  });

  it("has no MCP before the Articles heading (the article map may still list MCP-titled articles)", async () => {
    const lines = await bodyLines();
    const before = lines.slice(0, lines.indexOf("## Articles")).join("\n");
    expect(lines.indexOf("## Articles")).toBeGreaterThan(0);
    expect(before).not.toMatch(/MCP/);
  });

  it("has no link to the colophon's #mcp anchor", async () => {
    const body = await fetchBody();
    expect(body).not.toContain("#mcp");
  });

  it("keeps the article map and the Site links", async () => {
    const body = await fetchBody();
    expect(body).toContain("## Articles");
    expect(body).toContain("## Site");
    expect(body).toContain(`- [Home](${SITE_URL}/)`);
    expect(body).toContain(`(${SITE_URL}/colophon)`);
  });
});

describe("GET /llms.txt section order", () => {
  it("has the Articles section before the Site section", async () => {
    const lines = await bodyLines();
    const articles = lines.indexOf("## Articles");
    const site = lines.indexOf("## Site");
    expect(articles).toBeGreaterThanOrEqual(0);
    expect(site).toBeGreaterThanOrEqual(0);
    expect(articles).toBeLessThan(site);
  });
});

describe("GET /llms.txt articles", () => {
  it("links every corpus article's Medium URL at least once", async () => {
    const body = await fetchBody();
    for (const article of ARTICLES) {
      expect(body).toContain(article.url);
    }
  });

  it("writes every Articles list line as a Medium link", async () => {
    const lines = articleLines(await bodyLines());
    const items = lines.filter((l) => l.startsWith("- ["));
    expect(items.length).toBeGreaterThan(0);
    for (const line of items) {
      expect(line).toMatch(ARTICLE_LINE);
    }
  });

  it("lists each article under every theme it is assigned to, with the title as its link text", async () => {
    const lines = articleLines(await bodyLines());
    const items = lines.filter((l) => l.startsWith("- ["));
    const memberships = ARTICLES.reduce(
      (sum, a) => sum + (themes.assignments[a.slug] ?? []).filter((id) => themes.themes.some((t) => t.id === id)).length,
      0
    );
    expect(items).toHaveLength(memberships);
    for (const article of ARTICLES) {
      const matches = items.filter((l) => l.endsWith(`(${article.url})`));
      expect(matches).toHaveLength((themes.assignments[article.slug] ?? []).length);
      for (const m of matches) {
        expect(m).toBe(`- [${article.title.replace(/[[\]]/g, "\\$&")}](${article.url})`);
      }
    }
  });

  it("writes theme headings in the order of article-themes.json, skipping empty themes", async () => {
    const lines = await bodyLines();
    const headings = lines.filter((l) => l.startsWith("### ")).map((l) => l.slice(4));
    const expected = themes.themes
      .filter((t) => ARTICLES.some((a) => themes.assignments[a.slug]?.includes(t.id)))
      .map((t) => t.name);
    expect(expected.length).toBeGreaterThan(0);
    expect(headings).toEqual(expected);
  });

  it("lists the articles in each theme newest first", async () => {
    const byUrl = new Map<string, Article>(ARTICLES.map((a) => [a.url, a]));
    const lines = articleLines(await bodyLines());
    let theme: string | null = null;
    let previous: Article | null = null;
    let checked = 0;
    for (const line of lines) {
      if (line.startsWith("### ")) {
        theme = line.slice(4);
        previous = null;
        continue;
      }
      const match = ARTICLE_LINE.exec(line);
      if (!match || theme === null) continue;
      const article = byUrl.get(match[2]);
      expect(article).toBeDefined();
      if (previous) {
        expect(previous.publishedAt >= article!.publishedAt).toBe(true);
        checked++;
      }
      previous = article!;
    }
    expect(checked).toBeGreaterThan(0);
  });

  it("escapes square brackets in titles", async () => {
    const member = ARTICLES.find((a) => themes.assignments[a.slug]?.length)!;
    const fake: Article = { ...member, title: "Why [brackets] matter", url: "https://medium.com/@tituslhy/bracket-test-1" };
    let response: Response | undefined;
    jest.isolateModules(() => {
      jest.doMock("@/lib/articles", () => ({ ARTICLES: [fake] }));
      // jest.isolateModules is synchronous and needs require(); the import rule does not apply here.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      response = (require("./route") as typeof route).GET();
    });
    jest.dontMock("@/lib/articles");
    const body = await response!.text();
    expect(body).toContain(`- [Why \\[brackets\\] matter](${fake.url})`);
  });
});

describe("GET /llms.txt site section", () => {
  it("uses absolute https links for every Site entry", async () => {
    const lines = await bodyLines();
    const site = lines.slice(lines.indexOf("## Site") + 1).filter((l) => l.startsWith("- ["));
    expect(site.length).toBeGreaterThan(0);
    for (const line of site) {
      expect(line).toMatch(/^- \[[^\]]+\]\(https:\/\/introducing-titus\.vercel\.app[^)]*\)$/);
    }
  });

  it("links the home page, each nav page and the colophon", async () => {
    const body = await fetchBody();
    expect(body).toContain(`- [Home](${SITE_URL}/)`);
    for (const { path } of SITE_PAGES) {
      expect(body).toContain(`(${SITE_URL}${path})`);
    }
    expect(body).toContain(`(${SITE_URL}/colophon)`);
  });
});

describe("GET /llms.txt tone", () => {
  // Article titles are Titus's own Medium titles, shown verbatim, so they are excluded: the rule covers the copy the route writes.
  it("keeps emoji and exclamation marks out of the route's own prose (everything except article titles)", async () => {
    const prose = (await bodyLines()).filter((l) => !l.startsWith("- ["));
    const text = prose.join("\n");
    expect(text).not.toContain("!");
    expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});
