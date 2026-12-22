import { render, screen, within } from "@testing-library/react";
import { A2A_PATH, COLOPHON_PATH, MCP_PATH } from "@/lib/content";
import ColophonTabs from "./ColophonTabs";

describe("ColophonTabs", () => {
  it("renders a labelled navigation with a link to each colophon page, in order", () => {
    render(<ColophonTabs current="how" />);

    const nav = screen.getByRole("navigation", { name: "Ask Titus pages" });
    const links = within(nav).getAllByRole("link");
    expect(links.map((a) => a.textContent)).toEqual(["How it works", "As an MCP", "As an A2A agent"]);
    expect(links).toHaveLength(3);
    expect(links[0]).toHaveAttribute("href", COLOPHON_PATH);
    expect(links[1]).toHaveAttribute("href", MCP_PATH);
    expect(links[2]).toHaveAttribute("href", A2A_PATH);
  });

  it("marks How it works as the current page when current is how, and not the other tabs", () => {
    render(<ColophonTabs current="how" />);

    expect(screen.getByRole("link", { name: "How it works" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "As an MCP" })).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("link", { name: "As an A2A agent" })).not.toHaveAttribute("aria-current");
  });

  it("marks As an MCP as the current page when current is mcp, and not the other tabs", () => {
    render(<ColophonTabs current="mcp" />);

    expect(screen.getByRole("link", { name: "As an MCP" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "How it works" })).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("link", { name: "As an A2A agent" })).not.toHaveAttribute("aria-current");
  });

  it("marks As an A2A agent as the current page when current is a2a, and no other tab", () => {
    render(<ColophonTabs current="a2a" />);

    expect(screen.getByRole("link", { name: "As an A2A agent" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "How it works" })).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("link", { name: "As an MCP" })).not.toHaveAttribute("aria-current");
  });

  it("uses no transition-colors class anywhere in its markup, so the hover swap is instant", () => {
    const { container } = render(<ColophonTabs current="mcp" />);

    expect(container.innerHTML).not.toContain("transition-colors");
    container.querySelectorAll("[class]").forEach((el) => {
      expect(el.getAttribute("class")).not.toMatch(/transition-colors/);
    });
  });
});
