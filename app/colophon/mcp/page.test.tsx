import { render, screen, within } from "@testing-library/react";
import { COLOPHON_PATH, MCP_PATH, MCP_URL } from "@/lib/content";
import { EMAIL } from "@/lib/profile";
import { MAX_TOPICS, PAGE_SIZE } from "@/lib/search-config";
import McpPage, { metadata } from "./page";

const KEY_MAILTO = `mailto:${EMAIL}?subject=MCP%20key`;
const HEX_KEY = /[0-9a-f]{64}/i;

function snippet(label: string): HTMLElement {
  const block = screen.getByText(label, { selector: "p" }).parentElement as HTMLElement;
  const pre = block.querySelector("pre");
  if (!pre) throw new Error(`no pre under ${label}`);
  return pre;
}

describe("McpPage metadata", () => {
  it("uses the Ask Titus as an MCP title", () => {
    expect(metadata.title).toBe("Ask Titus as an MCP | Titus Lim");
  });

  it("names /colophon/mcp as its canonical path", () => {
    expect(MCP_PATH).toBe("/colophon/mcp");
    expect(metadata.alternates?.canonical).toBe(MCP_PATH);
  });
});

describe("McpPage content", () => {
  it("shows the server address from MCP_URL in its dark tile", () => {
    render(<McpPage />);

    expect(MCP_URL.endsWith("/api/mcp")).toBe(true);
    expect(screen.getByText(MCP_URL, { selector: "code" })).toBeInTheDocument();
  });

  it("has the h1 title and the colophon eyebrow", () => {
    render(<McpPage />);

    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("My writing, inside your agent");
    expect(screen.getByText("Colophon")).toBeInTheDocument();
  });

  it("draws the MCP diagram as two labelled SVGs that name /api/mcp", () => {
    render(<McpPage />);

    const images = screen.getAllByRole("img");
    expect(images).toHaveLength(2);
    images.forEach((svg) => expect(svg.getAttribute("aria-label") ?? "").toContain("/api/mcp"));
  });
});

describe("McpPage key mailto", () => {
  it("links to write for a key with the subject MCP key, in the tile and the closing row", () => {
    render(<McpPage />);

    const links = screen.getAllByRole("link", { name: "Write to me for a key →" });
    expect(links).toHaveLength(2);
    links.forEach((link) => expect(link).toHaveAttribute("href", KEY_MAILTO));
  });

  it("uses the profile email address in the mailto", () => {
    expect(KEY_MAILTO).toBe("mailto:tituslhy@gmail.com?subject=MCP%20key");
  });
});

describe("McpPage tools", () => {
  const TOOLS: [name: string, args: string][] = [
    ["search_writing", "topics (up to 3) · cursor"],
    ["read_article", "id · section"],
    ["browse_writing", "no arguments"],
  ];

  it.each(TOOLS)("names %s in code, with its arguments under it", (name, args) => {
    render(<McpPage />);

    const item = screen.getByText(name, { selector: "code" }).closest("li") as HTMLElement;
    expect(item).toBeInTheDocument();
    expect(within(item).getByText(args, { selector: "p" })).toBeInTheDocument();
  });

  it("lists exactly the three tools, in order", () => {
    render(<McpPage />);

    const names = Array.from(document.querySelectorAll("li code")).map((c) => c.textContent);
    expect(names).toEqual(TOOLS.map(([name]) => name));
  });
});

describe("McpPage connect snippets", () => {
  it.each(["Claude Code", "Cursor · .cursor/mcp.json", "Python · FastMCP"])("gives the %s snippet the server address and a key placeholder", (label) => {
    render(<McpPage />);

    const pre = snippet(label);
    expect(pre.textContent).toContain(MCP_URL);
    expect(pre.textContent).toContain("YOUR_KEY");
  });

  it("has exactly three snippets", () => {
    const { container } = render(<McpPage />);

    expect(container.querySelectorAll("pre")).toHaveLength(3);
  });

  it("never shows a real-looking 64-character hex key in the page text or markup", () => {
    const { container } = render(<McpPage />);

    expect(container.textContent).not.toMatch(HEX_KEY);
    expect(container.innerHTML).not.toMatch(HEX_KEY);
  });

  it("sends the bearer token only as the YOUR_KEY placeholder or the tile's <your key> wording", () => {
    const { container } = render(<McpPage />);

    expect(container.textContent).not.toMatch(/Bearer\s+(?!YOUR_KEY\b|<your key>)\S+/);
  });
});

describe("McpPage copy that repeats a config number", () => {
  // The page writes "three" in its tool arguments and in the Python snippet, as the route's own limits.
  // If either constant moves, this fails and the copy gets updated with it.
  it("says three topics and three articles a page, matching MAX_TOPICS and PAGE_SIZE", () => {
    expect(MAX_TOPICS).toBe(3);
    expect(PAGE_SIZE).toBe(3);
    const { container } = render(<McpPage />);

    expect(container.textContent).toContain("topics (up to 3)");
    expect(container.textContent).toContain("Finds my articles on up to three topics, three at a time");
  });
});

describe("McpPage navigation", () => {
  it("shows the Ask Titus tabs with As an MCP as the current page", () => {
    render(<McpPage />);

    const nav = screen.getByRole("navigation", { name: "Ask Titus pages" });
    expect(within(nav).getByRole("link", { name: "As an MCP" })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: "How it works" })).not.toHaveAttribute("aria-current");
    expect(within(nav).getByRole("link", { name: "How it works" })).toHaveAttribute("href", COLOPHON_PATH);
  });

  it("links back to the colophon with the How Ask Titus works link", () => {
    render(<McpPage />);

    expect(screen.getByRole("link", { name: "← How Ask Titus works" })).toHaveAttribute("href", COLOPHON_PATH);
  });
});
