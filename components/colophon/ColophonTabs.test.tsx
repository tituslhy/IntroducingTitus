import { render, screen, within } from "@testing-library/react";
import { COLOPHON_PATH, MCP_PATH } from "@/lib/content";
import ColophonTabs from "./ColophonTabs";

describe("ColophonTabs", () => {
  it("renders a labelled navigation with a link to each colophon page, in order", () => {
    render(<ColophonTabs current="how" />);

    const nav = screen.getByRole("navigation", { name: "Ask Titus pages" });
    const links = within(nav).getAllByRole("link");
    expect(links.map((a) => a.textContent)).toEqual(["How it works", "As an MCP"]);
    expect(links[0]).toHaveAttribute("href", COLOPHON_PATH);
    expect(links[1]).toHaveAttribute("href", MCP_PATH);
  });

  it("marks How it works as the current page when current is how, and not the MCP tab", () => {
    render(<ColophonTabs current="how" />);

    expect(screen.getByRole("link", { name: "How it works" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "As an MCP" })).not.toHaveAttribute("aria-current");
  });

  it("marks As an MCP as the current page when current is mcp, and not the How tab", () => {
    render(<ColophonTabs current="mcp" />);

    expect(screen.getByRole("link", { name: "As an MCP" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "How it works" })).not.toHaveAttribute("aria-current");
  });

  it("uses no transition-colors class anywhere in its markup, so the hover swap is instant", () => {
    const { container } = render(<ColophonTabs current="mcp" />);

    expect(container.innerHTML).not.toContain("transition-colors");
    container.querySelectorAll("[class]").forEach((el) => {
      expect(el.getAttribute("class")).not.toMatch(/transition-colors/);
    });
  });
});
