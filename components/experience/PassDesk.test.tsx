import { act, fireEvent, render, screen } from "@testing-library/react";
import { REVEAL_EVENT, SHOW_EVENT, requestShow, takePendingShow } from "@/lib/reveal";
import PassDesk from "./PassDesk";
import type { Pass } from "./StaffPasses";

const NAME = { preferred: "Titus Lim", full: "Lim Hsien Yong" };

// Oldest first, as they lie on the desk. "gamma" is the newest, so it is picked by default.
const passes: Pass[] = [
  { slug: "alpha", short: "Alpha", role: "First role", from: "Jan 2015", to: "Jan 2017", brand: { color: "oklch(0.5 0.1 20)", logo: "alpha.png" }, bottom: null },
  { slug: "beta", short: "Beta", role: "Second role", from: "Feb 2017", to: "Feb 2020", brand: { color: "oklch(0.5 0.1 120)", logo: "beta.png" }, bottom: null },
  { slug: "gamma", short: "Gamma", role: "Third role", from: "Mar 2020", to: null, brand: { color: "oklch(0.5 0.1 220)", logo: "gamma.png" }, bottom: null },
];

// Newest first, as they are listed. Each entry carries the id the pass scrolls to.
const roles = [...passes].reverse().map((p) => ({
  slug: p.slug,
  entry: <article id={`role-${p.slug}`}>{p.short} entry body</article>,
}));

const box = (slug: string) => document.querySelector<HTMLElement>(`[data-reveal="${slug}"]`) as HTMLElement;
const toggle = () => screen.getByRole("button", { name: /^Show (all \d+ roles|one at a time)/ });
const tab = (slug: string) => document.getElementById(`pass-${slug}`) as HTMLElement;

const originalMatchMedia = window.matchMedia;

function setReducedMotion(matches: boolean) {
  window.matchMedia = jest.fn((query: string) => ({
    matches,
    media: query,
    onchange: null,
    addListener: jest.fn(),
    removeListener: jest.fn(),
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    dispatchEvent: jest.fn(() => true),
  })) as unknown as typeof window.matchMedia;
}

let scrollSpy: jest.SpyInstance;

beforeEach(() => {
  setReducedMotion(false);
  scrollSpy = jest.spyOn(Element.prototype, "scrollIntoView");
  scrollSpy.mockClear();
});

afterEach(() => {
  window.matchMedia = originalMatchMedia;
  jest.restoreAllMocks();
});

describe("PassDesk", () => {
  describe("default view", () => {
    it("picks the newest pass by default, and shows only that role", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      expect(tab("gamma")).toHaveAttribute("aria-selected", "true");
      expect(box("gamma")).not.toHaveAttribute("hidden");
      expect(box("beta")).toHaveAttribute("hidden");
      expect(box("alpha")).toHaveAttribute("hidden");
    });

    it("keeps every role in the DOM, hidden, so the page can still find them", () => {
      const { container } = render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      expect(container.querySelectorAll("[data-reveal]")).toHaveLength(roles.length);
      expect(document.getElementById("role-alpha")).toBeInTheDocument();
      expect(document.getElementById("role-alpha")!.closest("[hidden]")).toBe(box("alpha"));
    });

    it("lists the roles newest first, in the order given", () => {
      const { container } = render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      expect(Array.from(container.querySelectorAll("[data-reveal]"), (el) => el.getAttribute("data-reveal"))).toEqual(["gamma", "beta", "alpha"]);
    });

    it("shows the toggle as not pressed, counting every role", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      expect(toggle()).toHaveAttribute("aria-pressed", "false");
      expect(toggle()).toHaveTextContent("Show all 3 roles ↓");
    });

    it("renders the toggle inside the staff-pass desk, as its footer", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      expect(tab("gamma").closest("[role='tablist']")!.parentElement).toContainElement(toggle());
    });
  });

  describe("picking one at a time", () => {
    it("shows only the picked pass's role when another pass is picked", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      fireEvent.click(tab("alpha"));
      expect(box("alpha")).not.toHaveAttribute("hidden");
      expect(box("gamma")).toHaveAttribute("hidden");
      expect(box("beta")).toHaveAttribute("hidden");
    });

    it("does not scroll when picking a pass while only one role shows", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      fireEvent.click(tab("alpha"));
      expect(scrollSpy).not.toHaveBeenCalled();
    });
  });

  describe("show all", () => {
    it("shows every role, and marks the toggle pressed with its other label", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      fireEvent.click(toggle());
      expect(toggle()).toHaveAttribute("aria-pressed", "true");
      expect(toggle()).toHaveTextContent("Show one at a time");
      for (const p of passes) expect(box(p.slug)).not.toHaveAttribute("hidden");
    });

    it("goes back to one role at a time, keeping the picked pass, when toggled off", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      fireEvent.click(tab("alpha"));
      fireEvent.click(toggle());
      fireEvent.click(toggle());
      expect(toggle()).toHaveAttribute("aria-pressed", "false");
      expect(box("alpha")).not.toHaveAttribute("hidden");
      expect(box("gamma")).toHaveAttribute("hidden");
    });

    it("scrolls the picked pass's role into view, smoothly, when picking with every role shown", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      fireEvent.click(toggle());
      fireEvent.click(tab("alpha"));
      expect(scrollSpy).toHaveBeenCalledTimes(1);
      expect(scrollSpy).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
      expect(scrollSpy.mock.instances[0]).toBe(document.getElementById("role-alpha"));
    });

    it("scrolls instantly when the visitor prefers reduced motion", () => {
      setReducedMotion(true);
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      fireEvent.click(toggle());
      fireEvent.click(tab("beta"));
      expect(scrollSpy).toHaveBeenCalledWith({ behavior: "auto", block: "start" });
      expect(scrollSpy.mock.instances[0]).toBe(document.getElementById("role-beta"));
    });

    it("asks the reduced-motion query, not some other one", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      fireEvent.click(toggle());
      fireEvent.click(tab("beta"));
      expect(window.matchMedia).toHaveBeenCalledWith("(prefers-reduced-motion: reduce)");
    });

    it("does not throw when picking with every role shown, if the role's anchor is missing", () => {
      render(<PassDesk passes={[passes[0], passes[2]]} name={NAME} roles={[roles[0], roles[2]]} />);
      fireEvent.click(toggle());
      document.getElementById("role-alpha")?.remove();
      expect(() => fireEvent.click(tab("alpha"))).not.toThrow();
      expect(tab("alpha")).toHaveAttribute("aria-selected", "true");
      expect(scrollSpy).not.toHaveBeenCalled();
    });
  });

  describe("reveal", () => {
    it("picks the role a reveal event names, showing it instead of the current pick", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      const hidden = box("beta");
      expect(hidden).toHaveAttribute("hidden");
      act(() => {
        hidden.dispatchEvent(new CustomEvent(REVEAL_EVENT, { bubbles: true, detail: "beta" }));
      });
      expect(tab("beta")).toHaveAttribute("aria-selected", "true");
      expect(tab("gamma")).toHaveAttribute("aria-selected", "false");
      expect(box("beta")).not.toHaveAttribute("hidden");
      expect(box("gamma")).toHaveAttribute("hidden");
    });

    it("ignores a reveal event with no slug", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      act(() => {
        box("beta").dispatchEvent(new CustomEvent(REVEAL_EVENT, { bubbles: true, detail: "" }));
      });
      expect(tab("gamma")).toHaveAttribute("aria-selected", "true");
    });

    it("ignores a reveal event that does not come from inside the role list", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      act(() => {
        tab("alpha").dispatchEvent(new CustomEvent(REVEAL_EVENT, { bubbles: true, detail: "alpha" }));
      });
      expect(tab("gamma")).toHaveAttribute("aria-selected", "true");
      expect(box("alpha")).toHaveAttribute("hidden");
    });

    it("stops listening once unmounted", () => {
      const { unmount } = render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      const hidden = box("beta");
      unmount();
      // The detached box still exists; dispatching on it must not throw or touch React state.
      expect(() => hidden.dispatchEvent(new CustomEvent(REVEAL_EVENT, { bubbles: true, detail: "beta" }))).not.toThrow();
    });
  });

  describe("a show request from Ask Titus", () => {
    const allShown = () => passes.every((p) => !box(p.slug).hasAttribute("hidden"));
    const show = (el: Element, ids: string[]) => act(() => { el.dispatchEvent(new CustomEvent(SHOW_EVENT, { bubbles: true, detail: { ids } })); });

    beforeEach(() => {
      // Clear any request left by an earlier test.
      takePendingShow(() => true);
    });

    it("gives the toggle the id Ask Titus points at", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      expect(toggle()).toHaveAttribute("id", "all-roles");
    });

    it("shows every role when a SHOW_EVENT naming all-roles reaches the toggle", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      expect(box("alpha")).toHaveAttribute("hidden");
      show(toggle(), ["all-roles"]);
      expect(allShown()).toBe(true);
      expect(toggle()).toHaveAttribute("aria-pressed", "true");
      expect(toggle()).toHaveTextContent("Show one at a time");
    });

    it("shows every role when all-roles is one of several ids", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      show(toggle(), ["all-roles", "dossier"]);
      expect(allShown()).toBe(true);
    });

    it("shows every role when requestShow is called on the toggle", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      act(() => requestShow(toggle(), ["all-roles"]));
      expect(allShown()).toBe(true);
    });

    it("keeps every role shown if the request comes twice", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      show(toggle(), ["all-roles"]);
      show(toggle(), ["all-roles"]);
      expect(allShown()).toBe(true);
      expect(toggle()).toHaveAttribute("aria-pressed", "true");
    });

    it("does not turn on show-all for a request that names a role", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      show(toggle(), ["role-uob"]);
      expect(toggle()).toHaveAttribute("aria-pressed", "false");
      expect(box("alpha")).toHaveAttribute("hidden");
      expect(box("beta")).toHaveAttribute("hidden");
    });

    it("does not turn on show-all for a request with no ids", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      show(toggle(), []);
      expect(toggle()).toHaveAttribute("aria-pressed", "false");
    });

    it("shows every role on mount when the request was made before the desk rendered", () => {
      requestShow(document.createElement("button"), ["all-roles"]);
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      expect(allShown()).toBe(true);
      expect(toggle()).toHaveAttribute("aria-pressed", "true");
    });

    it("takes the pending request once, so it is not replayed", () => {
      requestShow(document.createElement("button"), ["all-roles"]);
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      expect(takePendingShow(() => true)).toBeNull();
    });

    it("leaves a pending request for another owner alone when it does not name all-roles", () => {
      requestShow(document.createElement("button"), ["role-uob"]);
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      expect(toggle()).toHaveAttribute("aria-pressed", "false");
      expect(takePendingShow(() => true)).toEqual(["role-uob"]);
    });

    it("stops listening once unmounted", () => {
      const { unmount } = render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      const button = toggle();
      unmount();
      expect(() => show(button, ["all-roles"])).not.toThrow();
    });
  });

  describe("several roles from Ask Titus", () => {
    const selectedSlugs = () => passes.filter((p) => tab(p.slug).getAttribute("aria-selected") === "true").map((p) => p.slug);
    const shownSlugs = () => passes.filter((p) => !box(p.slug).hasAttribute("hidden")).map((p) => p.slug);
    const showIds = (el: Element, ids: string[]) =>
      act(() => {
        el.dispatchEvent(new CustomEvent(SHOW_EVENT, { bubbles: true, detail: { ids } }));
      });

    beforeEach(() => {
      // Clear any request left by an earlier test.
      takePendingShow(() => true);
    });

    it("picks every pass a SHOW_EVENT names, and shows their roles together", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      showIds(box("alpha"), ["role-alpha", "role-beta"]);
      expect(tab("alpha")).toHaveAttribute("aria-selected", "true");
      expect(tab("beta")).toHaveAttribute("aria-selected", "true");
      expect(tab("gamma")).toHaveAttribute("aria-selected", "false");
      expect(shownSlugs()).toEqual(["alpha", "beta"]);
    });

    it("marks the tablist multiselectable when a request picks several passes", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      showIds(box("alpha"), ["role-alpha", "role-beta"]);
      expect(screen.getByRole("tablist")).toHaveAttribute("aria-multiselectable", "true");
    });

    it("gives the role list the id Ask Titus scrolls to", () => {
      const { container } = render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      expect(container.querySelector("#experience-roles")).toContainElement(box("gamma"));
    });

    it("picks a request's roles in the order it names them, without repeats", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      showIds(box("alpha"), ["role-beta", "role-alpha", "role-beta"]);
      expect(tab("alpha")).toHaveAttribute("aria-selected", "true");
      expect(tab("beta")).toHaveAttribute("aria-selected", "true");
      expect(selectedSlugs()).toEqual(["alpha", "beta"]);
    });

    it("ignores a role it does not know, and picks the rest it names", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      showIds(box("alpha"), ["role-nasa", "role-beta"]);
      expect(selectedSlugs()).toEqual(["beta"]);
      expect(shownSlugs()).toEqual(["beta"]);
    });

    it("ignores ids that are not roles, even when they are mixed in with roles", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      showIds(box("alpha"), ["edu-smu", "tool-python", "role-alpha"]);
      expect(selectedSlugs()).toEqual(["alpha"]);
    });

    it("leaves the current pick alone when nothing it names is a known role", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      showIds(box("alpha"), ["role-nasa", "edu-smu"]);
      expect(selectedSlugs()).toEqual(["gamma"]);
      expect(shownSlugs()).toEqual(["gamma"]);
    });

    it("leaves the current pick alone when the request names nothing", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      showIds(box("alpha"), []);
      expect(selectedSlugs()).toEqual(["gamma"]);
    });

    it("shows the picked roles on mount when the request was made before the desk rendered", () => {
      requestShow(document.createElement("button"), ["role-alpha", "role-beta"]);
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      expect(selectedSlugs()).toEqual(["alpha", "beta"]);
      expect(shownSlugs()).toEqual(["alpha", "beta"]);
    });

    it("takes a pending roles request once, so it is not replayed", () => {
      requestShow(document.createElement("button"), ["role-alpha", "role-beta"]);
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      expect(takePendingShow(() => true)).toBeNull();
    });

    it("leaves a pending request that names no known role for someone else", () => {
      requestShow(document.createElement("button"), ["role-nasa"]);
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      expect(selectedSlugs()).toEqual(["gamma"]);
      expect(takePendingShow(() => true)).toEqual(["role-nasa"]);
    });

    it("goes back to one pass when the visitor clicks a pass after several were picked", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      showIds(box("alpha"), ["role-alpha", "role-beta"]);
      fireEvent.click(tab("alpha"));
      expect(selectedSlugs()).toEqual(["alpha"]);
      expect(shownSlugs()).toEqual(["alpha"]);
      expect(screen.getByRole("tablist")).not.toHaveAttribute("aria-multiselectable");
    });

    it("scrolls to the clicked role, and still picks just it, when every role is listed", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      showIds(box("alpha"), ["role-alpha", "role-beta"]);
      fireEvent.click(toggle());
      scrollSpy.mockClear();
      fireEvent.click(tab("beta"));
      expect(selectedSlugs()).toEqual(["beta"]);
      expect(scrollSpy).toHaveBeenCalledTimes(1);
      expect(scrollSpy.mock.instances[0]).toBe(document.getElementById("role-beta"));
    });

    it("still replaces every picked pass with the one a reveal names", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      showIds(box("alpha"), ["role-alpha", "role-beta"]);
      act(() => {
        box("alpha").dispatchEvent(new CustomEvent(REVEAL_EVENT, { bubbles: true, detail: "gamma" }));
      });
      expect(selectedSlugs()).toEqual(["gamma"]);
      expect(shownSlugs()).toEqual(["gamma"]);
    });
  });

  describe("show all after several picks from Ask Titus", () => {
    const selectedSlugs = () => passes.filter((p) => tab(p.slug).getAttribute("aria-selected") === "true").map((p) => p.slug);
    const shownSlugs = () => passes.filter((p) => !box(p.slug).hasAttribute("hidden")).map((p) => p.slug);
    const showIds = (el: Element, ids: string[]) =>
      act(() => {
        el.dispatchEvent(new CustomEvent(SHOW_EVENT, { bubbles: true, detail: { ids } }));
      });

    beforeEach(() => {
      // Clear any request left by an earlier test.
      takePendingShow(() => true);
    });

    it("keeps only the newest of several picked roles when show-all is turned on and then off", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      showIds(box("alpha"), ["role-alpha", "role-beta"]);
      fireEvent.click(toggle());
      fireEvent.click(toggle());
      expect(toggle()).toHaveAttribute("aria-pressed", "false");
      expect(toggle()).toHaveTextContent("Show all 3 roles");
      expect(selectedSlugs()).toEqual(["beta"]);
      expect(shownSlugs()).toEqual(["beta"]);
      expect(tab("beta")).toHaveAttribute("aria-selected", "true");
      expect(tab("alpha")).toHaveAttribute("aria-selected", "false");
    });

    it("does not change the picked passes when show-all is turned on", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      showIds(box("alpha"), ["role-alpha", "role-beta"]);
      fireEvent.click(toggle());
      expect(toggle()).toHaveAttribute("aria-pressed", "true");
      expect(selectedSlugs()).toEqual(["alpha", "beta"]);
      expect(tab("gamma")).toHaveAttribute("aria-selected", "false");
    });

    it("keeps the newest in list order, not the one named first in the request", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      showIds(box("alpha"), ["role-beta", "role-alpha"]);
      fireEvent.click(toggle());
      fireEvent.click(toggle());
      expect(selectedSlugs()).toEqual(["beta"]);
      expect(shownSlugs()).toEqual(["beta"]);
    });

    it("keeps the newest of three picked roles", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      showIds(box("alpha"), ["role-alpha", "role-beta", "role-gamma"]);
      expect(selectedSlugs()).toEqual(["alpha", "beta", "gamma"]);
      fireEvent.click(toggle());
      fireEvent.click(toggle());
      expect(selectedSlugs()).toEqual(["gamma"]);
      expect(shownSlugs()).toEqual(["gamma"]);
    });

    it("leaves a single picked role as it is when show-all is toggled on and off", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      fireEvent.click(tab("alpha"));
      fireEvent.click(toggle());
      expect(selectedSlugs()).toEqual(["alpha"]);
      fireEvent.click(toggle());
      expect(selectedSlugs()).toEqual(["alpha"]);
      expect(shownSlugs()).toEqual(["alpha"]);
      expect(screen.getByRole("tablist")).not.toHaveAttribute("aria-multiselectable");
    });

    it("leaves the default pick (newest) as it is when toggled on and off", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      fireEvent.click(toggle());
      fireEvent.click(toggle());
      expect(selectedSlugs()).toEqual(["gamma"]);
      expect(shownSlugs()).toEqual(["gamma"]);
    });

    it("lets the next pick work as usual after toggling off", () => {
      render(<PassDesk passes={passes} name={NAME} roles={roles} />);
      showIds(box("alpha"), ["role-alpha", "role-beta"]);
      fireEvent.click(toggle());
      fireEvent.click(toggle());
      fireEvent.click(tab("alpha"));
      expect(selectedSlugs()).toEqual(["alpha"]);
      expect(shownSlugs()).toEqual(["alpha"]);
    });
  });

  describe("an empty desk", () => {
    it("renders the toggle with zero roles, and no role boxes", () => {
      render(<PassDesk passes={[]} name={NAME} roles={[]} />);
      expect(toggle()).toHaveTextContent("Show all 0 roles ↓");
      expect(document.querySelectorAll("[data-reveal]")).toHaveLength(0);
    });
  });
});
