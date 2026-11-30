import themesFile from "@/content/article-themes.json";
import { ARTICLES } from "@/lib/articles";
import { ARTICLE_COUNT_SHORT, COLOPHON_PATH, MCP_URL, SITE_URL } from "@/lib/content";
import { CURRENT_ROLE, NAME, SIGN_OFF_TITLE, SITE_PAGES } from "@/lib/profile";
import { newestFirst, type Themes } from "@/lib/writing-tree";

// ---------------------------------------------------------------------------
// /llms.txt: a plain-text map of the site for agents (https://llmstxt.org).
// Generated from the corpus and the themes, never hand-written, so it can't
// drift from the articles. Static: built once, at build time.
// ---------------------------------------------------------------------------

export const dynamic = "force-static";

function render(): string {
  const themes = themesFile as Themes;
  const lines = [
    `# ${NAME.preferred}`,
    "",
    `> ${SIGN_OFF_TITLE} in ${CURRENT_ROLE.location}. ${ARTICLE_COUNT_SHORT} on building production AI systems.`,
    "",
    `My articles are open to agents over MCP (Model Context Protocol, Streamable HTTP, read-only). ` +
      `Connect to ${MCP_URL} to search them, read them in full, or browse them by theme. ` +
      `Setup is on the colophon: ${SITE_URL}${COLOPHON_PATH}#mcp.`,
    "",
    "## Articles",
  ];
  for (const theme of themes.themes) {
    const members = ARTICLES.filter((a) => themes.assignments[a.slug]?.includes(theme.id)).sort(newestFirst);
    if (members.length === 0) continue;
    lines.push("", `### ${theme.name}`, ...members.map((a) => `- [${a.title.replace(/[[\]]/g, String.raw`\$&`)}](${a.url})`));
  }
  lines.push(
    "",
    "## Site",
    `- [Home](${SITE_URL}/)`,
    ...SITE_PAGES.map((p) => `- [${p.label}](${SITE_URL}${p.path})`),
    `- [Ask Titus: how it works](${SITE_URL}${COLOPHON_PATH})`,
    ""
  );
  return lines.join("\n");
}

export function GET(): Response {
  return new Response(render(), { headers: { "content-type": "text/plain; charset=utf-8" } });
}
