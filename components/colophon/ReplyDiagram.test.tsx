import { fireEvent, render, screen } from "@testing-library/react";
import { MAX_ARTICLES_PER_REPLY, MAX_READING_CALLS, MAX_TOPICS, MIN_SCORE, RELEVANT, SECTION_BUDGET_CHARS, PAGE_SIZE, STAGE2_MAX } from "@/lib/search-config";
import ReplyDiagram, { McpDiagram } from "./ReplyDiagram";

describe("ReplyDiagram", () => {
  it("renders a desktop and a mobile SVG, each labelled as an image", () => {
    const { container } = render(<ReplyDiagram articleCount={65} />);

    const svgs = container.querySelectorAll('svg[role="img"]');
    expect(svgs).toHaveLength(2);
    expect(screen.getAllByRole("img")).toHaveLength(2);
  });

  it("describes the search_writing path and the article count in each label", () => {
    const { container } = render(<ReplyDiagram articleCount={65} />);

    for (const svg of Array.from(container.querySelectorAll('svg[role="img"]'))) {
      const label = svg.getAttribute("aria-label") ?? "";
      expect(label).toContain("search_writing");
      expect(label).toContain("65 articles");
    }
  });

  it("labels the agent loop, GPT, the tools and the round-trip arrows in both SVGs", () => {
    const { container } = render(<ReplyDiagram articleCount={65} />);

    for (const svg of Array.from(container.querySelectorAll('svg[role="img"]'))) {
      const text = svg.textContent ?? "";
      for (const label of ["AGENT LOOP", "≤4 rounds", "GPT", "TOOLS", "show_on_page", "search_writing", "calls", "results", "answer"]) {
        expect(text).toContain(label);
      }
      expect(text).toMatch(/article text back to GPT/);
    }
  });

  it("describes the round trip in each aria-label", () => {
    const { container } = render(<ReplyDiagram articleCount={65} />);

    for (const svg of Array.from(container.querySelectorAll('svg[role="img"]'))) {
      const label = svg.getAttribute("aria-label") ?? "";
      expect(label).toContain("the tool results go back to GPT for the next round, for at most four rounds");
    }
  });

  it("shows the filter box as noul × articleCount, using the count passed in", () => {
    render(<ReplyDiagram articleCount={12} />);

    // The reply flow's Jev filter, once in each SVG. The MCP server's own filter lives in McpDiagram.
    expect(screen.getAllByText("noul × 12")).toHaveLength(2);
    expect(screen.queryByText("noul × 65")).not.toBeInTheDocument();
  });
});

describe("ReplyDiagram read_writing", () => {
  it("shows the read_writing tool in both SVGs", () => {
    const { container } = render(<ReplyDiagram articleCount={65} />);

    for (const svg of Array.from(container.querySelectorAll('svg[role="img"]'))) {
      expect(svg.textContent ?? "").toContain("read_writing");
    }
  });
});

describe("ReplyDiagram search_writing topics", () => {
  it("labels the search tool search_writing(topics) and says it searches each topic separately", () => {
    const { container } = render(<ReplyDiagram articleCount={65} />);

    for (const svg of Array.from(container.querySelectorAll('svg[role="img"]'))) {
      expect(svg.textContent ?? "").toContain("search_writing(topics)");
      expect(svg.getAttribute("aria-label") ?? "").toMatch(/each topic separately/i);
    }
  });
});

describe("ReplyDiagram two routes", () => {
  const svgsOf = (container: HTMLElement) => Array.from(container.querySelectorAll('svg[role="img"]'));

  it("draws the topic split and the merge, in both SVGs", () => {
    const { container } = render(<ReplyDiagram articleCount={65} />);

    for (const svg of svgsOf(container)) {
      const text = svg.textContent ?? "";
      expect(text).toContain("topic 1");
      expect(text).toContain("merge");
      expect(text).toContain("round-robin");
    }
  });

  it("draws the library-map route with no search, in both SVGs", () => {
    const { container } = render(<ReplyDiagram articleCount={65} />);

    for (const svg of svgsOf(container)) {
      const text = svg.textContent ?? "";
      expect(text).toContain("read_writing");
      expect(text).toContain("library map");
      expect(text).toContain("no search");
    }
  });

  it("both routes meet at Jev sections, under the reply cap, in both SVGs", () => {
    const { container } = render(<ReplyDiagram articleCount={12} />);

    for (const svg of svgsOf(container)) {
      const text = svg.textContent ?? "";
      expect(text).toContain("Jev sections");
      expect(text).toContain(`≤${MAX_ARTICLES_PER_REPLY} articles a reply`);
    }
  });

  it("the description covers both routes", () => {
    const { container } = render(<ReplyDiagram articleCount={65} />);

    for (const svg of svgsOf(container)) {
      const label = svg.getAttribute("aria-label") ?? "";
      expect(label).toContain("library map");
      expect(label).toContain("read_writing");
      expect(label).toContain("Jev sections");
      expect(label).toMatch(/merge/i);
    }
  });
});

describe("ReplyDiagram either route, one call", () => {
  // The desktop SVG is hidden on mobile (class "hidden"); the mobile SVG is the one shown as a block.
  const desktopSvg = (container: HTMLElement) =>
    Array.from(container.querySelectorAll('svg[role="img"]')).find((s) => s.classList.contains("hidden")) as SVGElement;
  const mobileSvg = (container: HTMLElement) =>
    Array.from(container.querySelectorAll('svg[role="img"]')).find((s) => s.classList.contains("block")) as SVGElement;

  it("marks the two routes as alternatives, in both SVGs", () => {
    const { container } = render(<ReplyDiagram articleCount={65} />);

    for (const svg of [desktopSvg(container), mobileSvg(container)]) {
      const texts = Array.from(svg.querySelectorAll("text")).map((t) => t.textContent?.trim());
      expect(texts).toContain("or");
    }
  });

  it("says one search_writing call searches every topic, in each SVG", () => {
    const { container } = render(<ReplyDiagram articleCount={65} />);

    expect(desktopSvg(container).textContent ?? "").toContain("one call: each topic searched separately");
    expect(mobileSvg(container).textContent ?? "").toContain(`1 call, ≤${MAX_TOPICS} searches`);
  });

  it("the description says one route per call, and a reply can use both", () => {
    const { container } = render(<ReplyDiagram articleCount={65} />);

    for (const svg of Array.from(container.querySelectorAll('svg[role="img"]'))) {
      const label = svg.getAttribute("aria-label") ?? "";
      expect(label).toContain("one route per call");
      expect(label).toContain("a reply can use both");
      expect(label).toMatch(/in one call/i);
    }
  });
});

describe("ReplyDiagram names Jev's operations", () => {
  const desktopSvg = (container: HTMLElement) =>
    Array.from(container.querySelectorAll('svg[role="img"]')).find((s) => s.classList.contains("hidden")) as SVGElement;
  const mobileSvg = (container: HTMLElement) =>
    Array.from(container.querySelectorAll('svg[role="img"]')).find((s) => s.classList.contains("block")) as SVGElement;

  it("the rank box says score × top N, in both SVGs", () => {
    const { container } = render(<ReplyDiagram articleCount={65} />);

    for (const svg of [desktopSvg(container), mobileSvg(container)]) {
      expect(svg.textContent ?? "").toContain(`score × top ${STAGE2_MAX}`);
    }
  });

  it("the sections box says score per section and what it keeps, in both SVGs", () => {
    const { container } = render(<ReplyDiagram articleCount={65} />);

    for (const svg of [desktopSvg(container), mobileSvg(container)]) {
      const text = svg.textContent ?? "";
      expect(text).toContain("score × each section");
      expect(text).toContain(`keeps the best sections, ≤ ${SECTION_BUDGET_CHARS.toLocaleString("en-GB")} chars an article`);
    }
  });

  it("pass labels say what is measured, in both SVGs", () => {
    const { container } = render(<ReplyDiagram articleCount={65} />);

    for (const svg of [desktopSvg(container), mobileSvg(container)]) {
      const text = svg.textContent ?? "";
      expect(text).toContain(`p(yes) ≥ ${RELEVANT}`);
      expect(text).toContain(`≥ ${MIN_SCORE.toFixed(1)} of 3`);
    }
  });

  it("the description names noul and score, and each section", () => {
    const { container } = render(<ReplyDiagram articleCount={65} />);

    for (const svg of Array.from(container.querySelectorAll('svg[role="img"]'))) {
      const label = svg.getAttribute("aria-label") ?? "";
      expect(label).toContain("noul");
      expect(label).toContain("score");
      expect(label).toContain("each section");
    }
  });
});

describe("ReplyDiagram reading call limit", () => {
  it("shows the per-reply call limit of the reading tools, derived from MAX_READING_CALLS, in both SVGs", () => {
    const { container } = render(<ReplyDiagram articleCount={65} />);

    for (const svg of Array.from(container.querySelectorAll('svg[role="img"]'))) {
      expect(svg.textContent ?? "").toContain(`≤${MAX_READING_CALLS} calls`);
      expect(svg.getAttribute("aria-label") ?? "").toContain(`at most ${MAX_READING_CALLS} times per reply`);
    }
  });
});


describe("ReplyDiagram still figure (no replay state)", () => {
  it("draws no data-state attributes when state is not given", () => {
    const { container } = render(<ReplyDiagram articleCount={65} />);

    expect(container.querySelectorAll("[data-state]")).toHaveLength(0);
  });

  it("does not show recorded topics without state, even when topics are passed", () => {
    const { container } = render(<ReplyDiagram articleCount={65} topics={["LangChain", "LangGraph"]} />);

    const text = container.textContent ?? "";
    expect(text).not.toContain("LangChain");
    expect(text).not.toContain("LangGraph");
    expect(text).toContain("topic 1");
    expect(text).toContain("topic 1 · 2 · 3");
  });

  it("draws the record box in both SVGs, unkeyed to any state", () => {
    const { container } = render(<ReplyDiagram articleCount={65} />);

    const records = container.querySelectorAll('g[data-k="record"]');
    expect(records).toHaveLength(2);
    records.forEach((g) => expect(g).not.toHaveAttribute("data-state"));
  });
});

describe("ReplyDiagram record box", () => {
  const desktopSvg = (container: HTMLElement) =>
    Array.from(container.querySelectorAll('svg[role="img"]')).find((s) => s.classList.contains("hidden")) as SVGElement;
  const mobileSvg = (container: HTMLElement) =>
    Array.from(container.querySelectorAll('svg[role="img"]')).find((s) => s.classList.contains("block")) as SVGElement;

  it("says my record + library map on desktop and record + library map on mobile, with its sub-label", () => {
    const { container } = render(<ReplyDiagram articleCount={65} />);

    expect(desktopSvg(container).textContent ?? "").toContain("my record + library map");
    expect(desktopSvg(container).textContent ?? "").toContain("in the prompt");
    expect(mobileSvg(container).textContent ?? "").toContain("record + library map");
  });

  it("is lit while the first round runs, and done once it has finished", () => {
    const { container, rerender } = render(<ReplyDiagram articleCount={65} state={{ record: "lit" }} />);
    container.querySelectorAll('g[data-k="record"]').forEach((g) => {
      expect(g).toHaveAttribute("data-state", "lit");
      expect(g.querySelector("rect")).toHaveAttribute("fill", "var(--amber-hi)");
    });

    rerender(<ReplyDiagram articleCount={65} state={{ record: "done" }} />);
    container.querySelectorAll('g[data-k="record"]').forEach((g) => {
      expect(g).toHaveAttribute("data-state", "done");
      expect(g.querySelector("rect")).toHaveAttribute("fill", "var(--amber-soft)");
    });
  });
});

describe("ReplyDiagram replay state boxes", () => {
  it("gives every keyed box the state from the map in both SVGs", () => {
    const { container } = render(<ReplyDiagram articleCount={65} state={{ gpt: "lit", guards: "done" }} />);

    const gpt = container.querySelectorAll('g[data-k="gpt"]');
    expect(gpt.length).toBeGreaterThan(0);
    gpt.forEach((g) => expect(g).toHaveAttribute("data-state", "lit"));
    container.querySelectorAll('g[data-k="guards"]').forEach((g) => expect(g).toHaveAttribute("data-state", "done"));
  });

  it("treats a key left out of the map as idle, and fades it", () => {
    const { container } = render(<ReplyDiagram articleCount={65} state={{ gpt: "lit" }} />);

    const checks = container.querySelectorAll('g[data-k="checks"]');
    expect(checks.length).toBeGreaterThan(0);
    checks.forEach((g) => {
      expect(g).toHaveAttribute("data-state", "idle");
      expect(g).toHaveAttribute("opacity", "0.45");
    });
  });

  it("paints lit boxes in amber-hi and done boxes in amber-soft", () => {
    const { container, rerender } = render(<ReplyDiagram articleCount={65} state={{ gpt: "lit" }} />);
    container.querySelectorAll('g[data-k="gpt"] rect').forEach((r) => expect(r).toHaveAttribute("fill", "var(--amber-hi)"));

    rerender(<ReplyDiagram articleCount={65} state={{ gpt: "done" }} />);
    container.querySelectorAll('g[data-k="gpt"] rect').forEach((r) => expect(r).toHaveAttribute("fill", "var(--amber-soft)"));
  });

  it("keeps an accent box amber when it is idle, and plain paper for a non-accent one", () => {
    const { container } = render(<ReplyDiagram articleCount={65} state={{ gpt: "lit" }} />);

    container.querySelectorAll('g[data-k="merge"] rect').forEach((r) => expect(r).toHaveAttribute("fill", "var(--amber-soft)"));
    container.querySelectorAll('g[data-k="checks"] rect').forEach((r) => expect(r).toHaveAttribute("fill", "var(--paper)"));
  });

  it("turns an arrow amber once its key has run, and fades an arrow whose key is idle", () => {
    const { container, rerender } = render(<ReplyDiagram articleCount={65} state={{ record: "lit" }} />);
    const record = container.querySelector('path[data-k="record"]')!;
    expect(record).toHaveAttribute("stroke", "var(--dg-measure, var(--amber))");
    expect(record).toHaveAttribute("stroke-width", "1.6");

    rerender(<ReplyDiagram articleCount={65} state={{}} />);
    const idle = container.querySelector('path[data-k="record"]')!;
    expect(idle).toHaveAttribute("stroke", "var(--ink-soft)");
    expect(idle).toHaveAttribute("opacity", "0.4");
  });

  it("gives an arrow with no key the same stroke with or without state", () => {
    const still = render(<ReplyDiagram articleCount={65} />).container.querySelector("path:not([data-k])");
    const replay = render(<ReplyDiagram articleCount={65} state={{ gpt: "lit" }} />).container.querySelector("path:not([data-k])");

    expect(still).toHaveAttribute("stroke", "var(--ink-soft)");
    expect(replay).toHaveAttribute("stroke", "var(--ink-soft)");
  });
});

describe("ReplyDiagram recorded topics", () => {
  const desktopSvg = (container: HTMLElement) =>
    Array.from(container.querySelectorAll('svg[role="img"]')).find((s) => s.classList.contains("hidden")) as SVGElement;
  const mobileSvg = (container: HTMLElement) =>
    Array.from(container.querySelectorAll('svg[role="img"]')).find((s) => s.classList.contains("block")) as SVGElement;

  it("shows the recorded topics in the desktop topic boxes during a replay", () => {
    const { container } = render(<ReplyDiagram articleCount={65} state={{ search: "lit" }} topics={["LangChain", "LangGraph"]} />);

    const titles = Array.from(desktopSvg(container).querySelectorAll("text")).map((t) => t.textContent);
    expect(titles).toContain("LangChain");
    expect(titles).toContain("LangGraph");
  });

  it("fades the topic box past the recorded topics and leaves it unkeyed", () => {
    const { container } = render(<ReplyDiagram articleCount={65} state={{ search: "lit" }} topics={["LangChain", "LangGraph"]} />);

    const third = Array.from(desktopSvg(container).querySelectorAll("g")).find((g) => g.querySelector("text")?.textContent === "topic 3");
    expect(third).toBeDefined();
    expect(third).toHaveAttribute("opacity", "0.45");
    expect(third!.querySelector("[data-k]")).toBeNull();
  });

  it("joins the first three recorded topics into the mobile search box", () => {
    const { container } = render(
      <ReplyDiagram articleCount={65} state={{ search: "lit" }} topics={["LangChain", "LangGraph", "Helm", "Nginx"]} />
    );

    expect(mobileSvg(container).textContent ?? "").toContain("LangChain · LangGraph · Helm");
    expect(mobileSvg(container).textContent ?? "").not.toContain("Nginx");
  });

  it("keeps the topic placeholders on mobile when a replay has no recorded topics", () => {
    const { container } = render(<ReplyDiagram articleCount={65} state={{ search: "idle" }} />);

    expect(mobileSvg(container).textContent ?? "").toContain("topic 1 · 2 · 3");
  });
});

describe("ReplyDiagram stage tone", () => {
  it("draws a stage figure when tone is stage, and the paper figure by default", () => {
    const { container, rerender } = render(<ReplyDiagram articleCount={65} tone="stage" />);
    expect(container.querySelectorAll("figure.reply-stage")).toHaveLength(1);

    rerender(<ReplyDiagram articleCount={65} />);
    expect(container.querySelectorAll("figure.reply-stage")).toHaveLength(0);
    expect(container.querySelector("figure")).toHaveClass("my-[clamp(20px,3vw,32px)]");
  });
});

describe("ReplyDiagram measured and pickable boxes", () => {
  it("shows what a finished box measured in place of its explanation, in both SVGs", () => {
    const { container } = render(<ReplyDiagram articleCount={65} state={{ gpt: "done" }} measured={{ gpt: "round 1 · 0.90s" }} />);

    const measured = container.querySelectorAll("text[data-measured]");
    expect(measured).toHaveLength(2);
    measured.forEach((t) => expect(t.textContent).toBe("round 1 · 0.90s"));
    expect(container.textContent).not.toContain("answer, or call tools?");
  });

  it("keeps the explanation for a box that has not run, even when a measure is given", () => {
    const { container } = render(<ReplyDiagram articleCount={65} state={{ gpt: "idle" }} measured={{ gpt: "round 1 · 0.90s" }} />);

    expect(container.querySelectorAll("text[data-measured]")).toHaveLength(0);
    expect(container.textContent).toContain("answer, or call tools?");
  });

  it("makes a pickable box a button with its label, pressed state and key, in both SVGs", () => {
    render(<ReplyDiagram articleCount={65} pickable={{ gpt: "GPT: open 2 spans" }} selected="gpt" onPick={jest.fn()} />);

    const gpts = screen.getAllByRole("button", { name: "GPT: open 2 spans" });
    expect(gpts).toHaveLength(2);
    gpts.forEach((g) => {
      expect(g).toHaveAttribute("aria-pressed", "true");
      expect(g).toHaveAttribute("tabindex", "0");
      expect(g).toHaveAttribute("data-pick", "gpt");
    });
  });

  it("calls onPick with the key and the element on click, Enter and Space, but not on other keys", () => {
    const onPick = jest.fn();
    render(<ReplyDiagram articleCount={65} pickable={{ sections: "Jev sections: open 1 span" }} onPick={onPick} />);
    const [first] = screen.getAllByRole("button", { name: "Jev sections: open 1 span" });

    fireEvent.click(first);
    expect(onPick).toHaveBeenLastCalledWith("sections", first);
    fireEvent.keyDown(first, { key: "Enter" });
    fireEvent.keyDown(first, { key: " " });
    expect(onPick).toHaveBeenCalledTimes(3);
    fireEvent.keyDown(first, { key: "a" });
    expect(onPick).toHaveBeenCalledTimes(3);
  });

  it("makes the tool rows pickable too, in both SVGs", () => {
    render(<ReplyDiagram articleCount={65} pickable={{ show: "show_on_page: open 1 span" }} onPick={jest.fn()} />);

    expect(screen.getAllByRole("button", { name: "show_on_page: open 1 span" })).toHaveLength(2);
  });

  it("draws no buttons without a pick handler, even when labels are given", () => {
    render(<ReplyDiagram articleCount={65} pickable={{ gpt: "GPT: open 2 spans" }} />);

    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });
});

describe("ReplyDiagram tool rows carry the replay state", () => {
  it("gives each tool row its state during a replay", () => {
    const { container } = render(<ReplyDiagram articleCount={65} state={{ show: "lit", search: "done" }} />);

    expect(container.querySelector('text[data-k="show"]')).toHaveAttribute("data-state", "lit");
    expect(container.querySelector('text[data-k="search"]')).toHaveAttribute("data-state", "done");
    expect(container.querySelector('text[data-k="read"]')).toHaveAttribute("data-state", "idle");
  });

  it("leaves the state off the tool rows of a still figure", () => {
    const { container } = render(<ReplyDiagram articleCount={65} />);

    container.querySelectorAll("text[data-k]").forEach((t) => expect(t).not.toHaveAttribute("data-state"));
  });
});

describe("ReplyDiagram voice step", () => {
  const svgs = (container: HTMLElement) => Array.from(container.querySelectorAll('svg[role="img"]')) as SVGElement[];
  const desktopSvg = (container: HTMLElement) => svgs(container).find((s) => s.classList.contains("hidden"))!;
  const mobileSvg = (container: HTMLElement) => svgs(container).find((s) => !s.classList.contains("hidden"))!;
  const num = (el: Element | null, attr: string) => Number(el?.getAttribute(attr));

  it("draws a dashed voice box, made on your device for spoken questions only, in both SVGs", () => {
    const { container } = render(<ReplyDiagram articleCount={65} />);

    for (const svg of svgs(container)) {
      const voice = svg.querySelector('g[data-k="voice"]');
      expect(voice).not.toBeNull();
      expect(voice!.querySelector("rect")).toHaveAttribute("stroke-dasharray", "4 3");
      expect(voice!.textContent).toContain("voice, on your device");
      expect(voice!.textContent).toContain("spoken questions only");
    }
  });

  it("puts the voice step after the drawer, with a dashed arrow into it, in both SVGs", () => {
    const { container } = render(<ReplyDiagram articleCount={65} />);

    for (const svg of svgs(container)) {
      const drawer = svg.querySelector('g[data-k="drawer"]')!;
      const voice = svg.querySelector('g[data-k="voice"]')!;
      expect(drawer.compareDocumentPosition(voice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      const arrows = svg.querySelectorAll('path[data-k="voice"]');
      expect(arrows.length).toBeGreaterThan(0);
      expect(arrows[0]).toHaveAttribute("stroke-dasharray", "4 3");
    }
  });

  it("keeps the end marker last: after the voice box, on desktop to its right and on mobile below it", () => {
    const { container } = render(<ReplyDiagram articleCount={65} />);

    for (const svg of svgs(container)) {
      const ends = svg.querySelectorAll('[data-terminal="end"]');
      expect(ends).toHaveLength(1);
      const voice = svg.querySelector('g[data-k="voice"]')!;
      expect(voice.compareDocumentPosition(ends[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }

    const dRect = desktopSvg(container).querySelector('g[data-k="voice"] rect')!;
    const dEnd = desktopSvg(container).querySelector('[data-terminal="end"] circle')!;
    expect(num(dEnd, "cx")).toBeGreaterThan(num(dRect, "x") + num(dRect, "width"));

    const mRect = mobileSvg(container).querySelector('g[data-k="voice"] rect')!;
    const mEnd = mobileSvg(container).querySelector('[data-terminal="end"] circle')!;
    expect(num(mEnd, "cy")).toBeGreaterThan(num(mRect, "y") + num(mRect, "height"));
  });

  it("keeps the end marker inside each SVG's view box", () => {
    const { container } = render(<ReplyDiagram articleCount={65} />);

    for (const svg of svgs(container)) {
      const [minX, minY, w, h] = (svg.getAttribute("viewBox") ?? "").split(" ").map(Number);
      const g = svg.querySelector('[data-terminal="end"]')!;
      // The end marker sits inside the translated group in both layouts.
      const t = /translate\(([-\d.]+),\s*([-\d.]+)\)/.exec(g.closest("g[transform]")?.getAttribute("transform") ?? "") ?? ["", "0", "0"];
      const circle = g.querySelector("circle")!;
      const label = g.querySelector("text")!;
      const cx = num(circle, "cx") + Number(t[1]);
      const cy = num(circle, "cy") + Number(t[2]);
      expect(cx + 8).toBeLessThanOrEqual(minX + w);
      // The ring (r 7.5) and the "end" label (10.5px, its baseline at y) both fit above the bottom edge.
      expect(cy + 8).toBeLessThanOrEqual(minY + h);
      expect(num(label, "y") + Number(t[2]) + 4).toBeLessThanOrEqual(minY + h);
    }
  });

  it("starts the mobile diagram at the start marker: nothing is drawn above it, and the viewBox top is within 16 of it", () => {
    const { container } = render(<ReplyDiagram articleCount={65} />);
    const svg = mobileSvg(container);
    const dyOf = (el: Element) => {
      const t = /translate\(([-\d.]+),\s*([-\d.]+)\)/.exec(el.closest("g[transform]")?.getAttribute("transform") ?? "");
      return t ? Number(t[2]) : 0;
    };
    const attr = (el: Element, name: string) => Number(el.getAttribute(name));
    const [, minY] = (svg.getAttribute("viewBox") ?? "").split(" ").map(Number);

    const startCircle = svg.querySelector('[data-terminal="start"] circle')!;
    const startTop = attr(startCircle, "cy") + dyOf(startCircle) - attr(startCircle, "r");

    // Drawn tops: a rect's top edge, a circle's top, and a text's cap height above its baseline (about 0.75em).
    const tops: [string, number][] = [];
    svg.querySelectorAll("rect").forEach((r) => tops.push(["rect", attr(r, "y") + dyOf(r)]));
    svg.querySelectorAll("circle").forEach((c) => tops.push(["circle", attr(c, "cy") + dyOf(c) - attr(c, "r")]));
    svg.querySelectorAll("text").forEach((t) =>
      tops.push([`text "${t.textContent}"`, attr(t, "y") + dyOf(t) - 0.75 * Number(t.getAttribute("font-size") ?? 12)])
    );
    expect(tops.filter(([, top]) => top < startTop).map(([what]) => what)).toEqual([]);
    expect(Math.abs(minY - startTop)).toBeLessThanOrEqual(16);
  });

  it("the description says a spoken question's reply is also read aloud on the visitor's device, and a typed one ends at the drawer", () => {
    const { container } = render(<ReplyDiagram articleCount={65} />);

    for (const svg of svgs(container)) {
      const label = svg.getAttribute("aria-label") ?? "";
      expect(label).toMatch(/If the question was spoken, the reply is also read aloud by a voice made on the visitor's device/);
      expect(label).toMatch(/a typed question ends at the drawer/);
    }
  });

  it("stays idle and faded during a replay, since a recorded reply is typed", () => {
    const { container } = render(<ReplyDiagram articleCount={65} state={{ answer: "done", checks: "done", drawer: "done" }} />);

    const voice = container.querySelectorAll('g[data-k="voice"]');
    expect(voice).toHaveLength(2);
    voice.forEach((g) => {
      expect(g).toHaveAttribute("data-state", "idle");
      expect(g).toHaveAttribute("opacity", "0.45");
    });
  });
});

describe("ReplyDiagram fits its viewBoxes to what it draws", () => {
  it("ends each viewBox within 16 of the lowest drawn edge, in both SVGs, so no blank band is left where the MCP part was", () => {
    const { container } = render(<ReplyDiagram articleCount={65} />);

    for (const svg of Array.from(container.querySelectorAll('svg[role="img"]'))) {
      const [, minY, , h] = (svg.getAttribute("viewBox") ?? "").split(" ").map(Number);
      const dyOf = (el: Element) => {
        const t = /translate\(([-\d.]+),\s*([-\d.]+)\)/.exec(el.closest("g[transform]")?.getAttribute("transform") ?? "");
        return t ? Number(t[2]) : 0;
      };
      const attr = (el: Element, name: string) => Number(el.getAttribute(name));

      // Drawn bottoms: a rect's bottom edge, a circle's bottom, and a text's baseline plus its descent (about 4px).
      const bottoms: [string, number][] = [];
      svg.querySelectorAll("rect").forEach((r) => bottoms.push(["rect", attr(r, "y") + dyOf(r) + attr(r, "height")]));
      svg.querySelectorAll("circle").forEach((c) => bottoms.push(["circle", attr(c, "cy") + dyOf(c) + attr(c, "r")]));
      svg.querySelectorAll("text").forEach((t) => bottoms.push([`text "${t.textContent}"`, attr(t, "y") + dyOf(t) + 4]));
      const lowest = Math.max(...bottoms.map(([, y]) => y));

      const viewBottom = minY + h;
      expect(viewBottom).toBeGreaterThanOrEqual(lowest);
      expect(viewBottom - lowest).toBeLessThanOrEqual(16);
    }
  });
});

describe("ReplyDiagram has no MCP parts (they live on McpDiagram)", () => {
  it("draws no agent or mcp keyed part and no MCP SERVER frame, in either SVG", () => {
    const { container } = render(<ReplyDiagram articleCount={65} />);

    expect(container.querySelectorAll('[data-k="agent"], [data-k="mcp"]')).toHaveLength(0);
    expect(container.querySelector('[data-frame="MCP SERVER"]')).toBeNull();
  });

  it("names no MCP server, /api/mcp or outside agent in either SVG, in its label or its drawing", () => {
    const { container } = render(<ReplyDiagram articleCount={65} />);

    for (const svg of Array.from(container.querySelectorAll('svg[role="img"]'))) {
      const label = svg.getAttribute("aria-label") ?? "";
      const text = svg.textContent ?? "";
      for (const s of ["MCP", "/api/mcp", "your agent"]) {
        expect(label).not.toContain(s);
        expect(text).not.toContain(s);
      }
    }
  });

  it("keeps only its own reply arrow markers, so none of them is an MCP one", () => {
    const { container } = render(<ReplyDiagram articleCount={65} />);

    const ids = Array.from(container.querySelectorAll("marker")).map((m) => m.id);
    expect(ids.length).toBeGreaterThan(0);
    ids.forEach((id) => expect(id).toMatch(/^reply-arrow-[hv]$/));
    container.querySelectorAll("path[marker-end]").forEach((p) => {
      expect(p.getAttribute("marker-end")).not.toContain("mcp-arrow-");
    });
  });
});

describe("ReplyDiagram Jev filter pass label", () => {
  it("still shows the Jev filter's pass label on desktop", () => {
    const { container } = render(<ReplyDiagram articleCount={65} />);

    const desktop = Array.from(container.querySelectorAll('svg[role="img"]')).find((s) => s.classList.contains("hidden")) as SVGElement;
    expect(desktop.textContent ?? "").toContain(`p(yes) ≥ ${RELEVANT}`);
  });
});

describe("McpDiagram (the MCP server on its own, for /colophon/mcp)", () => {
  // Every key the MCP parts use, and the only ones the figure draws.
  const svgsOf = (container: HTMLElement) => Array.from(container.querySelectorAll('svg[role="img"]')) as SVGElement[];
  const desktopSvg = (container: HTMLElement) => svgsOf(container).find((s) => s.classList.contains("hidden")) as SVGElement;
  const mobileSvg = (container: HTMLElement) => svgsOf(container).find((s) => s.classList.contains("block")) as SVGElement;
  const bothSvgs = (container: HTMLElement) => [desktopSvg(container), mobileSvg(container)];
  /** The four boxes keyed 'mcp' in an SVG, in drawing order: server, Jev filter, Jev rank, merge. */
  const mcpBoxes = (svg: Element) => Array.from(svg.querySelectorAll('g[data-k="mcp"]'));
  const MCP_TITLES = ["MCP server", "Jev filter", "Jev rank", "merge"];

  type PlacedRect = { el: Element; owner: string | null; x: number; y: number; w: number; h: number };
  /** Every rect in an SVG with the translate of its enclosing <g transform> applied. Owner: its data-k, or "frame:<label>" for a labelled frame. */
  function placedRects(svg: Element): PlacedRect[] {
    return Array.from(svg.querySelectorAll("rect")).map((el) => {
      const t = /translate\(([-\d.]+),\s*([-\d.]+)\)/.exec(el.closest("g[transform]")?.getAttribute("transform") ?? "");
      const dx = t ? Number(t[1]) : 0;
      const dy = t ? Number(t[2]) : 0;
      const frame = el.closest("g[data-frame]");
      return {
        el,
        owner: el.closest("g[data-k]")?.getAttribute("data-k") ?? (frame ? `frame:${frame.getAttribute("data-frame")}` : null),
        x: Number(el.getAttribute("x")) + dx,
        y: Number(el.getAttribute("y")) + dy,
        w: Number(el.getAttribute("width")),
        h: Number(el.getAttribute("height")),
      };
    });
  }
  /** Strict overlap: rects that only touch along an edge do not count. */
  const overlaps = (a: PlacedRect, b: PlacedRect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const contains = (outer: PlacedRect, inner: PlacedRect) =>
    inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;

  it("renders a desktop and a mobile SVG, each labelled as an image", () => {
    const { container } = render(<McpDiagram articleCount={65} />);

    expect(svgsOf(container)).toHaveLength(2);
    expect(screen.getAllByRole("img")).toHaveLength(2);
  });

  it("labels each SVG with /api/mcp, the three tools, the key, and the article count passed in", () => {
    const { container } = render(<McpDiagram articleCount={12} />);

    for (const svg of svgsOf(container)) {
      const label = svg.getAttribute("aria-label") ?? "";
      for (const s of ["MCP", "/api/mcp", "search_writing", "read_article", "browse_writing", "with a key", "private", "12 articles"]) {
        expect(label).toContain(s);
      }
      expect(label).not.toContain("65 articles");
    }
  });

  it("describes the search path, the cursor, and that read_article and browse_writing skip the search, in each aria-label", () => {
    const { container } = render(<McpDiagram articleCount={65} />);

    for (const svg of svgsOf(container)) {
      const label = svg.getAttribute("aria-label") ?? "";
      expect(label).toContain(`${PAGE_SIZE} articles and a cursor`);
      expect(label).toContain("skips Jev sections");
      expect(label).toContain("read_article and browse_writing read straight from the corpus, with no search");
    }
  });

  it("shows the agent box and the four MCP boxes in order, in both SVGs", () => {
    const { container } = render(<McpDiagram articleCount={65} />);

    for (const svg of bothSvgs(container)) {
      const agent = svg.querySelector('g[data-k="agent"]')!;
      expect(agent.textContent).toContain("your agent");
      expect(agent.textContent).toContain("Claude, Cursor, …");
      expect(mcpBoxes(svg).map((g) => g.querySelector("text")?.textContent)).toEqual(MCP_TITLES);
      expect(mcpBoxes(svg).find((g) => g.textContent?.includes("/api/mcp · 3 tools"))).toBeDefined();
    }
  });

  it("draws the agent box and every MCP box dashed, and the MCP arrows dashed, in both SVGs", () => {
    const { container } = render(<McpDiagram articleCount={65} />);

    for (const svg of bothSvgs(container)) {
      expect(svg.querySelector('g[data-k="agent"] rect')).toHaveAttribute("stroke-dasharray", "4 3");
      const boxes = mcpBoxes(svg);
      expect(boxes).toHaveLength(4);
      boxes.forEach((g) => expect(g.querySelector("rect")).toHaveAttribute("stroke-dasharray", "4 3"));
      const arrows = svg.querySelectorAll('path[data-k="mcp"]');
      expect(arrows.length).toBeGreaterThan(0);
      arrows.forEach((a) => expect(a).toHaveAttribute("stroke-dasharray", "4 3"));
    }
  });

  it("points its arrows at its own mcp-arrow markers, one per SVG, and never at a reply arrow", () => {
    const { container } = render(<McpDiagram articleCount={65} />);

    const desktop = desktopSvg(container);
    const mobile = mobileSvg(container);
    expect(desktop.querySelector('marker#mcp-arrow-h')).not.toBeNull();
    expect(mobile.querySelector('marker#mcp-arrow-v')).not.toBeNull();
    desktop.querySelectorAll('path[data-k="mcp"]').forEach((a) => expect(a.getAttribute("marker-end")).toBe("url(#mcp-arrow-h)"));
    mobile.querySelectorAll('path[data-k="mcp"]').forEach((a) => expect(a.getAttribute("marker-end")).toBe("url(#mcp-arrow-v)"));

    const ids = Array.from(container.querySelectorAll("marker")).map((m) => m.id);
    ids.forEach((id) => expect(id).toMatch(/^mcp-arrow-[hv]$/));
    container.querySelectorAll("[marker-end]").forEach((el) => expect(el.getAttribute("marker-end")).not.toContain("reply-arrow"));
  });

  it("does not collide with ReplyDiagram's marker ids when both are on one page", () => {
    const { container } = render(
      <>
        <ReplyDiagram articleCount={65} />
        <McpDiagram articleCount={65} />
      </>
    );

    const ids = Array.from(container.querySelectorAll("marker")).map((m) => m.id);
    expect(ids).toEqual(expect.arrayContaining(["reply-arrow-h", "reply-arrow-v", "mcp-arrow-h", "mcp-arrow-v"]));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("shows the Jev filter as noul × N and the rank as score × top N, once in each SVG", () => {
    const { container } = render(<McpDiagram articleCount={12} />);

    expect(screen.getAllByText("noul × 12")).toHaveLength(2);
    expect(screen.getAllByText(`score × top ${STAGE2_MAX}`)).toHaveLength(2);
    expect(screen.queryByText("noul × 65")).not.toBeInTheDocument();
    expect(container.querySelectorAll('g[data-k="mcp"] text').length).toBeGreaterThan(0);
  });

  it("frames the MCP server in a dashed amber frame labelled MCP SERVER, in both SVGs", () => {
    const { container } = render(<McpDiagram articleCount={65} />);

    for (const svg of bothSvgs(container)) {
      const frame = svg.querySelector('g[data-frame="MCP SERVER"]')!;
      expect(frame).not.toBeNull();
      const rect = frame.querySelector("rect")!;
      expect(rect).toHaveAttribute("stroke-dasharray", "4 3");
      expect(rect).toHaveAttribute("stroke", "var(--amber)");
      expect(frame.textContent).toContain("MCP SERVER");
    }
    // The "read-only" note is on desktop only: the mobile frame's note is empty.
    expect(desktopSvg(container).querySelector('g[data-frame="MCP SERVER"]')!.textContent).toContain("read-only");
    expect(mobileSvg(container).querySelector('g[data-frame="MCP SERVER"]')!.textContent).not.toContain("read-only");
  });

  it("draws every part at full opacity with no data-state, since no replay lights it, in both SVGs", () => {
    const { container } = render(<McpDiagram articleCount={65} />);

    for (const svg of bothSvgs(container)) {
      for (const g of [svg.querySelector('g[data-k="agent"]')!, ...mcpBoxes(svg), svg.querySelector('g[data-frame="MCP SERVER"]')!]) {
        expect(g).not.toHaveAttribute("data-state");
        expect(g).toHaveAttribute("opacity", "1");
      }
      svg.querySelectorAll('path[data-k="mcp"]').forEach((a) => {
        expect(a).not.toHaveAttribute("data-state");
        expect(a).toHaveAttribute("opacity", "1");
      });
    }
  });

  it("has no buttons and no pick targets, in either SVG", () => {
    const { container } = render(<McpDiagram articleCount={65} />);

    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(container.querySelectorAll("[data-pick]")).toHaveLength(0);
  });

  it("labels the MCP arrows' notes on desktop and mobile", () => {
    const { container } = render(<McpDiagram articleCount={65} />);

    const desktopTexts = Array.from(desktopSvg(container).querySelectorAll("text")).map((t) => t.textContent?.trim());
    for (const s of [
      `${PAGE_SIZE} at a time,`,
      "plus a cursor",
      `search_writing: ${PAGE_SIZE} articles and a cursor back to your agent`,
      "read_article · browse_writing: straight from the corpus, no search",
      "search_writing skips Jev sections: your model picks from the outline",
    ]) {
      expect(desktopTexts).toContain(s);
    }

    const mobileTexts = Array.from(mobileSvg(container).querySelectorAll("text")).map((t) => t.textContent?.trim());
    for (const s of [`${PAGE_SIZE} cards`, "+ cursor", "read_article · browse_writing:", "straight from the corpus", "search skips Jev sections:", "your model picks from the outline"]) {
      expect(mobileTexts).toContain(s);
    }
  });

  it("keeps every MCP box inside the frame and clear of the other MCP boxes, in both SVGs", () => {
    const { container } = render(<McpDiagram articleCount={65} />);

    for (const svg of bothSvgs(container)) {
      const rects = placedRects(svg);
      const frame = rects.find((r) => r.owner === "frame:MCP SERVER")!;
      const mcp = rects.filter((r) => r.owner === "mcp");
      expect(frame).toBeDefined();
      expect(mcp).toHaveLength(4);
      mcp.forEach((box) => expect(contains(frame, box)).toBe(true));
      mcp.forEach((a, i) => mcp.slice(i + 1).forEach((b) => expect(overlaps(a, b)).toBe(false)));
    }
  });

  it("keeps the frame clear of every rect except the MCP boxes it holds, in both SVGs", () => {
    const { container } = render(<McpDiagram articleCount={65} />);

    for (const svg of bothSvgs(container)) {
      const rects = placedRects(svg);
      const frame = rects.find((r) => r.owner === "frame:MCP SERVER")!;
      const clashes = rects
        .filter((o) => o.el !== frame.el && o.owner !== "mcp" && overlaps(frame, o))
        .map((o) => o.owner ?? "untagged");
      expect(clashes).toEqual([]);
    }
  });

  it("keeps the agent box outside the frame and clear of every other rect, in both SVGs", () => {
    const { container } = render(<McpDiagram articleCount={65} />);

    for (const svg of bothSvgs(container)) {
      const rects = placedRects(svg);
      const agent = rects.find((r) => r.owner === "agent")!;
      const frame = rects.find((r) => r.owner === "frame:MCP SERVER")!;
      expect(agent).toBeDefined();
      expect(overlaps(agent, frame)).toBe(false);
      const clashes = rects.filter((o) => o.el !== agent.el && overlaps(agent, o)).map((o) => o.owner ?? "untagged");
      expect(clashes).toEqual([]);
    }
  });

  it("keeps the agent box, the frame and the MCP boxes inside the viewBox, in both SVGs", () => {
    const { container } = render(<McpDiagram articleCount={65} />);

    for (const svg of bothSvgs(container)) {
      const [vx, vy, vw, vh] = (svg.getAttribute("viewBox") ?? "").split(" ").map(Number);
      const parts = placedRects(svg).filter((r) => r.owner === "agent" || r.owner === "mcp" || r.owner === "frame:MCP SERVER");
      expect(parts).toHaveLength(6);
      for (const r of parts) {
        expect(r.x).toBeGreaterThanOrEqual(vx);
        expect(r.y).toBeGreaterThanOrEqual(vy);
        expect(r.x + r.w).toBeLessThanOrEqual(vx + vw);
        expect(r.y + r.h).toBeLessThanOrEqual(vy + vh);
      }
    }
  });

  it("ends each viewBox within 16 of the bottom of the MCP frame, in both SVGs", () => {
    const { container } = render(<McpDiagram articleCount={65} />);

    for (const svg of bothSvgs(container)) {
      const [, minY, , h] = (svg.getAttribute("viewBox") ?? "").split(" ").map(Number);
      const frame = placedRects(svg).find((r) => r.owner === "frame:MCP SERVER")!;
      const frameBottom = frame.y + frame.h;
      const viewBottom = minY + h;
      expect(viewBottom).toBeGreaterThanOrEqual(frameBottom);
      expect(viewBottom - frameBottom).toBeLessThanOrEqual(16);
    }
  });

  it("starts the mobile viewBox within 16 of the top of the agent box, with nothing above it", () => {
    const { container } = render(<McpDiagram articleCount={65} />);
    const svg = mobileSvg(container);

    const [, minY] = (svg.getAttribute("viewBox") ?? "").split(" ").map(Number);
    const agent = placedRects(svg).find((r) => r.owner === "agent")!;
    expect(agent.y).toBeGreaterThanOrEqual(minY);
    expect(agent.y - minY).toBeLessThanOrEqual(16);
  });

  it("fits the sub-labels of the agent box and every MCP box inside their boxes at about 6.3px a character, in both SVGs", () => {
    const { container } = render(<McpDiagram articleCount={65} />);

    for (const svg of bothSvgs(container)) {
      for (const g of [svg.querySelector('g[data-k="agent"]')!, ...mcpBoxes(svg)]) {
        const box = g.querySelector("rect")!;
        // The first text is the title; the rest are the sub-label.
        const subs = Array.from(g.querySelectorAll("text")).slice(1);
        expect(subs.length).toBeGreaterThan(0);
        for (const sub of subs) {
          expect(sub).toHaveAttribute("font-size", "10.5");
          expect((sub.textContent ?? "").length * 6.3).toBeLessThanOrEqual(Number(box.getAttribute("width")));
        }
      }
    }
  });
});
