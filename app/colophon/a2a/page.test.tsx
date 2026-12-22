import { render, screen, within } from "@testing-library/react";
import { A2A_CARD_URL, A2A_PATH, A2A_URL, COLOPHON_PATH, SITE_URL } from "@/lib/content";
import { EMAIL } from "@/lib/profile";
import A2aPage, { metadata } from "./page";

const KEY_MAILTO = `mailto:${EMAIL}?subject=A2A%20key`;
const HEX_KEY = /[0-9a-f]{64}/i;

function snippet(label: string): HTMLElement {
  const block = screen.getByText(label, { selector: "p" }).parentElement as HTMLElement;
  const pre = block.querySelector("pre");
  if (!pre) throw new Error(`no pre under ${label}`);
  return pre;
}

function section(title: string): HTMLElement {
  const heading = screen
    .getAllByRole("heading", { level: 2 })
    .find((h) => (h.textContent ?? "").includes(title));
  if (!heading) throw new Error(`no h2 containing ${title}`);
  return heading.closest("section") as HTMLElement;
}

describe("A2aPage metadata", () => {
  it("uses the Ask Titus as an A2A agent title", () => {
    expect(metadata.title).toBe("Ask Titus as an A2A agent | Titus Lim");
  });

  it("names /colophon/a2a as its canonical path and Open Graph url", () => {
    expect(A2A_PATH).toBe("/colophon/a2a");
    expect(metadata.alternates?.canonical).toBe(A2A_PATH);
    expect((metadata.openGraph as { url?: string } | undefined)?.url).toBe(A2A_PATH);
  });

  it("has a non-empty description that mentions A2A", () => {
    expect(typeof metadata.description).toBe("string");
    expect(metadata.description).not.toBe("");
    expect(metadata.description).toMatch(/A2A/);
  });
});

describe("A2aPage tabs", () => {
  it("shows the Ask Titus tabs with As an A2A agent as the only current page", () => {
    render(<A2aPage />);

    const nav = screen.getByRole("navigation", { name: "Ask Titus pages" });
    expect(within(nav).getByRole("link", { name: "As an A2A agent" })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: "As an A2A agent" })).toHaveAttribute("href", A2A_PATH);
    expect(within(nav).getByRole("link", { name: "How it works" })).not.toHaveAttribute("aria-current");
    expect(within(nav).getByRole("link", { name: "As an MCP" })).not.toHaveAttribute("aria-current");
  });
});

describe("A2aPage masthead", () => {
  it("has the h1 title and the colophon eyebrow", () => {
    render(<A2aPage />);

    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("My agent, for your agent");
    expect(screen.getByText("Colophon")).toBeInTheDocument();
  });
});

describe("A2aPage dark tile", () => {
  it("shows the A2A endpoint and the agent card address in code elements", () => {
    render(<A2aPage />);

    expect(A2A_URL).toBe(`${SITE_URL}/api/a2a`);
    expect(A2A_CARD_URL).toBe(`${SITE_URL}/.well-known/agent-card.json`);
    expect(screen.getByText(A2A_URL, { selector: "code" })).toBeInTheDocument();
    expect(screen.getByText(A2A_CARD_URL, { selector: "code" })).toBeInTheDocument();
  });

  it("says calls need Authorization: Bearer and get a 401 without one", () => {
    render(<A2aPage />);

    const text = document.body.textContent ?? "";
    expect(text).toContain("Authorization: Bearer");
    expect(text).toContain("401");
  });
});

describe("A2aPage key mailto", () => {
  it("links to write for a key with the subject A2A key, in the tile and the foot", () => {
    render(<A2aPage />);

    const links = screen.getAllByRole("link", { name: /Write to me for a key/ });
    expect(links).toHaveLength(2);
    links.forEach((link) => expect(link).toHaveAttribute("href", KEY_MAILTO));
  });

  it("uses the profile email address in the mailto", () => {
    expect(KEY_MAILTO).toBe("mailto:tituslhy@gmail.com?subject=A2A%20key");
  });
});

describe("A2aPage sections", () => {
  const TITLES = ["MCP or A2A", "The two skills", "Connect your agent", "Limits and privacy"];

  it("has the four sections in order, each headed by its folio and title", () => {
    render(<A2aPage />);

    const headings = screen.getAllByRole("heading", { level: 2 });
    expect(headings).toHaveLength(4);
    headings.forEach((h, i) => {
      expect(h.textContent ?? "").toContain(TITLES[i]);
      const folio = `0${i + 1}`;
      expect(Array.from(h.querySelectorAll("span")).some((s) => s.textContent === folio)).toBe(true);
    });
  });

  it("MCP or A2A explains both protocols", () => {
    render(<A2aPage />);

    const text = section("MCP or A2A").textContent ?? "";
    expect(text).toMatch(/MCP/);
    expect(text).toMatch(/A2A/);
  });
});

describe("A2aPage two skills", () => {
  it("names the ask and fit_brief skill ids, with fit_brief in code", () => {
    render(<A2aPage />);

    const skills = section("The two skills");
    expect(within(skills).getByText("fit_brief", { selector: "code" })).toBeInTheDocument();
    expect(within(skills).getByText("ask", { selector: "code" })).toBeInTheDocument();
  });

  it("says a job description goes as a jobDescription data part", () => {
    render(<A2aPage />);

    expect(section("The two skills").textContent ?? "").toContain("jobDescription");
  });
});

describe("A2aPage connect snippet", () => {
  it("gives the Python a2a-sdk snippet the card resolver, the site address and a key placeholder", () => {
    render(<A2aPage />);

    const pre = snippet("Python · a2a-sdk");
    expect(pre.textContent).toContain("A2ACardResolver");
    expect(pre.textContent).toContain("YOUR_KEY");
    expect(pre.textContent).toContain(SITE_URL);
  });

  it("never shows a real-looking 64-character hex key in the page text or markup", () => {
    const { container } = render(<A2aPage />);

    expect(container.textContent).not.toMatch(HEX_KEY);
    expect(container.innerHTML).not.toMatch(HEX_KEY);
  });
});

describe("A2aPage limits and privacy", () => {
  it("states the ask limits: 10 questions a minute and 20 a day", () => {
    render(<A2aPage />);

    const text = section("Limits and privacy").textContent ?? "";
    expect(text).toContain("10 questions a minute");
    expect(text).toContain("20 a day");
  });

  it("states the fit_brief limits: 5 job descriptions every ten minutes and 30 a day", () => {
    render(<A2aPage />);

    const text = section("Limits and privacy").textContent ?? "";
    expect(text).toContain("5 job descriptions every ten minutes");
    expect(text).toContain("30 a day");
  });

  it("says a finished task is kept in server memory for ten minutes, then cleared at the latest when a paused server wakes or shuts down", () => {
    render(<A2aPage />);

    expect(section("Limits and privacy").textContent ?? "").toContain(
      "A finished task is kept in server memory so a client can fetch the result for ten minutes. After that it can’t be fetched, and it is cleared, at the latest when a paused server wakes or shuts down.",
    );
  });

  it("says fit_brief messages are never traced and that OpenAI writes the replies", () => {
    render(<A2aPage />);

    const text = document.body.textContent ?? "";
    expect(text).toContain("never traced");
    expect(text).toContain("OpenAI");
  });
});

describe("A2aPage copy rules", () => {
  it("has no exclamation marks and no emoji", () => {
    const { container } = render(<A2aPage />);

    expect(container.textContent).not.toContain("!");
    expect(container.textContent).not.toMatch(/[\uD800-\uDFFF]|[☀-➿]/);
  });

  it("puts every pre in a box that scrolls sideways itself, not the page", () => {
    const { container } = render(<A2aPage />);

    const pres = container.querySelectorAll("pre");
    expect(pres.length).toBeGreaterThan(0);
    pres.forEach((pre) => expect(pre).toHaveClass("overflow-x-auto"));
  });
});

describe("A2aPage foot", () => {
  it("links back to How Ask Titus works", () => {
    render(<A2aPage />);

    expect(screen.getByRole("link", { name: "← How Ask Titus works" })).toHaveAttribute("href", COLOPHON_PATH);
  });
});
