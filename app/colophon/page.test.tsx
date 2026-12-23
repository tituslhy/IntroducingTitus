import { render, screen, within } from "@testing-library/react";
import { A2A_PATH, MCP_PATH, MCP_URL } from "@/lib/content";
import { loadColophonTraces } from "@/lib/colophon-traces-load";
import { loadScorecard, type Scorecard } from "@/lib/eval-results";
import type { Recording } from "@/lib/colophon-trace";
import ColophonPage, { metadata } from "./page";

jest.mock("@/lib/eval-results", () => ({
  loadScorecard: jest.fn(() => null),
}));

// content/colophon-traces.json appears once the owner records it. Mock the loader so the
// walkthrough tests always see "no recording"; the TryIt branch has its own describe below.
// titlesFor stays real.
jest.mock("@/lib/colophon-traces-load", () => ({
  ...jest.requireActual("@/lib/colophon-traces-load"),
  loadColophonTraces: jest.fn(() => null),
}));

beforeEach(() => {
  jest.mocked(loadColophonTraces).mockReturnValue(null);
});

const REPO_URL = "https://github.com/tituslhy/IntroducingTitus";

const scorecard: Scorecard = {
  runAt: "2026-10-01T09:30:00Z",
  questionCount: 42,
  jevModel: "jev-1.13",
  toolCallAccuracy: 0.9,
  stage1Recall: 0.8,
  precisionAt2: null,
  abstainAccuracy: 1,
  noInvention: 0.5,
  recordAccuracy: null,
  pageSize: null,
};

function sectionTitles(): string[] {
  return screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent ?? "");
}

describe("ColophonPage metadata", () => {
  it("uses the How Ask Titus works title", () => {
    expect(metadata.title).toBe("How Ask Titus works | Titus Lim");
  });
});

describe("ColophonPage sections", () => {
  beforeEach(() => {
    jest.mocked(loadScorecard).mockReturnValue(null);
  });

  it("renders the section headings in order, numbered from 01", () => {
    render(<ColophonPage />);

    const headings = sectionTitles();
    expect(headings.map((h) => h.slice(0, 2))).toEqual(["01", "02", "03", "04", "05", "06", "07", "08"]);
    expect(headings.map((h) => h.slice(2))).toEqual([
      "The short version",
      "Anatomy of a reply",
      "One source of truth",
      "Guardrails",
      "Recruiter mode",
      "My writing, inside your agent",
      "What it won’t do",
      "Stack",
    ]);
  });

  it("hides the How it's tested section when there is no scorecard", () => {
    render(<ColophonPage />);

    expect(screen.queryByRole("heading", { name: /how it.s tested/i })).not.toBeInTheDocument();
  });

  it("shows How it's tested with percentages, question count and run date when a scorecard exists", () => {
    jest.mocked(loadScorecard).mockReturnValue(scorecard);
    render(<ColophonPage />);

    const headings = sectionTitles();
    expect(headings.map((h) => h.slice(0, 2))).toEqual(["01", "02", "03", "04", "05", "06", "07", "08", "09"]);
    expect(headings[6].slice(2)).toBe("How it’s tested");

    const section = screen.getByRole("heading", { name: /how it.s tested/i }).closest("section") as HTMLElement;
    const scoped = within(section);
    expect(scoped.getByText("90%")).toBeInTheDocument();
    expect(scoped.getByText("80%")).toBeInTheDocument();
    expect(scoped.getByText("n/a")).toBeInTheDocument();
    expect(scoped.getByText("100%")).toBeInTheDocument();
    expect(scoped.getByText("50%")).toBeInTheDocument();
    expect(scoped.getByText(/42 questions/)).toBeInTheDocument();
    expect(scoped.getByText(/1 October 2026/)).toBeInTheDocument();
    expect(scoped.getByText(/jev-1\.13/)).toBeInTheDocument();
  });

  it("labels the precision row with the page size the run used", () => {
    jest.mocked(loadScorecard).mockReturnValue({ ...scorecard, pageSize: 3 });
    render(<ColophonPage />);

    expect(screen.getByText("Precision@3")).toBeInTheDocument();
    expect(screen.queryByText("Precision@2")).not.toBeInTheDocument();
  });

  it("labels the precision row Precision@2 when the run recorded no page size", () => {
    jest.mocked(loadScorecard).mockReturnValue(scorecard);
    render(<ColophonPage />);

    expect(screen.getByText("Precision@2")).toBeInTheDocument();
  });

  it("describes the scenario replays in prose, with no numbers, covering career and writing questions", () => {
    jest.mocked(loadScorecard).mockReturnValue(scorecard);
    render(<ColophonPage />);

    const section = screen.getByRole("heading", { name: /how it.s tested/i }).closest("section") as HTMLElement;
    const sentence = (section.textContent ?? "")
      .split(/(?<=\.)\s+/)
      .find((s) => /replay/i.test(s));

    expect(sentence).toBeDefined();
    expect(sentence).toMatch(/career/i);
    expect(sentence).toMatch(/writing/i);
    expect(sentence).not.toMatch(/\d/);
  });
});

describe("ColophonPage content", () => {
  beforeEach(() => {
    jest.mocked(loadScorecard).mockReturnValue(null);
  });

  it("labels the example fit brief as an example and not a real posting", () => {
    render(<ColophonPage />);

    expect(screen.getByText("Example fit brief")).toBeInTheDocument();
    expect(screen.getByText("Not a real posting")).toBeInTheDocument();
  });

  it("says conversations are logged privately and never published", () => {
    render(<ColophonPage />);

    expect(screen.getByText(/conversations are logged, privately, so i can see where it goes wrong/i)).toBeInTheDocument();
    expect(screen.getByText(/they’re never published/i)).toBeInTheDocument();
  });

  it("links to the GitHub repository", () => {
    render(<ColophonPage />);

    expect(screen.getByRole("link", { name: "GitHub" })).toHaveAttribute("href", REPO_URL);
  });

  it("has no page-level back link: the site nav carries the way home", () => {
    render(<ColophonPage />);

    expect(screen.queryByRole("link", { name: /back to the site/i })).not.toBeInTheDocument();
  });

  it("credits the tool logos as trademarks of their owners", () => {
    render(<ColophonPage />);

    expect(
      screen.getByText("Tool logos are trademarks of their owners, shown to indicate tools I've used.")
    ).toBeInTheDocument();
  });

  it("offers the recruiter-mode entry point", () => {
    render(<ColophonPage />);

    expect(screen.getByRole("button", { name: /check a role against my record/i })).toBeInTheDocument();
  });

  it("describes stable footnotes", () => {
    render(<ColophonPage />);

    expect(document.body.textContent).toMatch(/keeps the same number for the whole conversation/i);
  });

  it("describes dated articles", () => {
    render(<ColophonPage />);

    expect(document.body.textContent).toMatch(/says when I wrote it/i);
  });

  it("describes long conversations", () => {
    render(<ColophonPage />);

    const text = document.body.textContent ?? "";
    expect(text).toMatch(/oldest exchanges/i);
    expect(text).toMatch(/keep their numbers/i);
  });

  it("won't-do list covers invented current views", () => {
    render(<ColophonPage />);

    const section = screen.getByRole("heading", { level: 2, name: /what it won[’']t do/i }).closest("section")!;
    const items = within(section).getAllByRole("listitem").map((li) => li.textContent ?? "");
    expect(items.some((text) => /what I[’']d use today/i.test(text))).toBe(true);
  });

  it("guardrails table lists rebuilt footnote numbers", () => {
    render(<ColophonPage />);

    const section = screen.getByRole("heading", { level: 2, name: /guardrails/i }).closest("section")!;
    const rows = within(within(section).getByRole("table")).getAllByRole("row").map((r) => r.textContent ?? "");
    expect(rows.some((text) => /Footnote numbers rebuilt server-side/i.test(text))).toBe(true);
  });

  it("won't-do list refuses to rank me against other candidates", () => {
    render(<ColophonPage />);

    const section = screen.getByRole("heading", { level: 2, name: /what it won[’']t do/i }).closest("section")!;
    const items = within(section).getAllByRole("listitem").map((li) => li.textContent ?? "");
    expect(items.some((text) => /rank me against/i.test(text))).toBe(true);
  });

  it("won't-do list says the site counts visits without cookies, and what it collects", () => {
    render(<ColophonPage />);

    const section = screen.getByRole("heading", { level: 2, name: /what it won[’']t do/i }).closest("section")!;
    const item = within(section).getByRole("listitem", {
      name: (_, el) => el.textContent?.replace(/^—/, "") === "Track you. Vercel counts visits to these pages without cookies: the page, the site you came from, your rough location, and your browser and device. Nothing you type is part of it.",
    });
    expect(item).toHaveTextContent(/^—Track you\. Vercel counts visits/);
    expect(within(item).getByText("Track you. Vercel counts visits to these pages without cookies: the page, the site you came from, your rough location, and your browser and device. Nothing you type is part of it.")).toBeInTheDocument();
  });

  it("walkthrough describes reading sections", () => {
    render(<ColophonPage />);

    const anatomy = screen.getByRole("heading", { level: 2, name: /anatomy of a reply/i }).closest("section")!;
    expect(anatomy.textContent ?? "").toMatch(/sections/i);
    expect(document.body.textContent ?? "").not.toMatch(/read in full/i);
  });
});

describe("ColophonPage new copy", () => {
  it("has a guided tour paragraph that names show_on_page and the See on page pills", () => {
    render(<ColophonPage />);

    const heading = screen.getByText("The guided tour");
    const section = heading.closest("section")!;
    expect(section.textContent ?? "").toMatch(/show_on_page/);
    expect(section.textContent ?? "").toMatch(/See on page/);
  });

  it("one source of truth names lib/about.ts beside lib/profile.ts", () => {
    render(<ColophonPage />);

    const section = screen.getByRole("heading", { level: 2, name: /one source of truth/i }).closest("section")!;
    expect(within(section).getByText("lib/profile.ts")).toBeInTheDocument();
    expect(within(section).getByText("lib/about.ts")).toBeInTheDocument();
  });

  it("reading in pages says a reply reads at most ten articles, and GPT gets three searches", () => {
    render(<ColophonPage />);

    const text = document.body.textContent ?? "";
    expect(text).toMatch(/A reply reads at most ten articles/);
    expect(text).toMatch(/gets three searches per reply/);
  });
});

describe("ColophonPage cards copy", () => {
  it("has a Cards entry after the guided tour that names show_card and A2UI v1.0, and says a question about my articles gets no card", () => {
    render(<ColophonPage />);

    const tour = screen.getByText("The guided tour");
    const cards = screen.getByText("Cards");
    expect(tour.compareDocumentPosition(cards) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const section = cards.closest("section")!;
    expect(section.textContent ?? "").toMatch(/show_card/);
    expect(section.textContent ?? "").toMatch(/A2UI v1\.0/);
    expect(section.textContent ?? "").toMatch(/gets no card: the Writing page is filtered/);
  });

  it("guardrails has a row saying cards are built by the server and checked as A2UI", () => {
    render(<ColophonPage />);

    const section = screen.getByRole("heading", { level: 2, name: /guardrails/i }).closest("section")!;
    const rows = within(within(section).getByRole("table")).getAllByRole("row").map((r) => r.textContent ?? "");
    expect(rows.some((text) => /Cards built by the server from my data, checked as A2UI before/.test(text))).toBe(true);
  });
});

describe("ColophonPage voice copy", () => {
  it("has a Voice entry after the Cards entry, saying the mic records up to a minute and transcribes with gpt-transcribe", () => {
    render(<ColophonPage />);

    const cards = screen.getByText("Cards");
    const voice = screen.getByText("Voice");
    expect(cards.compareDocumentPosition(voice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const section = voice.closest("section")!;
    expect(section.textContent ?? "").toMatch(/the mic beside Send records up to a minute/);
    expect(section.textContent ?? "").toMatch(/gpt-transcribe/);
  });

  it("the Voice entry says the names list is what keeps LangGraph spelled right", () => {
    render(<ColophonPage />);

    const section = screen.getByText("Voice").closest("section")!;
    expect(section.textContent ?? "").toMatch(/list of the names that come up here/);
    expect(section.textContent ?? "").toMatch(/LangGraph comes back as LangGraph/);
  });

  it("the Voice entry says the words go in the box, not straight into the chat", () => {
    render(<ColophonPage />);

    const section = screen.getByText("Voice").closest("section")!;
    expect(section.textContent ?? "").toMatch(/The words go in the box, not\s+straight into the chat/);
    expect(section.textContent ?? "").toMatch(/fix a misheard one before you send/);
  });

  it("the Voice entry says the clip and its words are not stored, logged or traced, and the log keeps size, format, timing, characters and the IP", () => {
    render(<ColophonPage />);

    const section = screen.getByText("Voice").closest("section")!;
    expect(section.textContent ?? "").toMatch(/I don’t store, log or trace it or its words/);
    expect(section.textContent ?? "").toMatch(/keeps its size, format and timing, how many characters came back/);
    expect(section.textContent ?? "").toMatch(/the IP the rate limit counts by, as chat’s does/);
  });

  it("the Voice entry says that where the browser can hear the voice level, it stops when you pause and sends nothing if it never heard you", () => {
    render(<ColophonPage />);

    const section = screen.getByText("Voice").closest("section")!;
    expect(section.textContent ?? "").toMatch(/Where the browser can hear your voice level, it stops when you pause/);
    expect(section.textContent ?? "").toMatch(/sends\s+nothing if it never heard you/);
  });

  it("guardrails has a row saying voice clips are transcribed into the box, never sent by themselves, and not kept", () => {
    render(<ColophonPage />);

    const section = screen.getByRole("heading", { level: 2, name: /guardrails/i }).closest("section")!;
    const rows = within(within(section).getByRole("table")).getAllByRole("row").map((r) => r.textContent ?? "");
    expect(rows.some((text) => /Voice clips transcribed into the box, never sent by themselves; I don’t keep them/.test(text))).toBe(true);
    expect(rows.some((text) => /A misheard question sent unchecked; recordings kept/.test(text))).toBe(true);
  });
});

describe("ColophonPage spoken replies", () => {
  const voiceEntry = () => {
    const label = screen.getByText("Voice");
    // The row's text sits in the element after its label (the Section's rows grid).
    return label.nextElementSibling as HTMLElement;
  };

  it("the Voice entry says a spoken question is answered out loud on a laptop, and that spoken replies work on computers only", () => {
    render(<ColophonPage />);

    const text = voiceEntry().textContent ?? "";
    expect(text).toMatch(/On a laptop or desktop, ask out loud and I answer out loud\. Spoken replies work on computers only/);
    expect(text).not.toMatch(/Ask out loud and I answer out loud/);
    expect(text).toMatch(/plain sentences, no lists, tables or links, kept short/);
    // A prompt's word budget is a setting, not a number a script produced (the colophon's rule).
    expect(text).not.toMatch(/\d+\s+words/);
    expect(text).toMatch(/type the next one and it comes back as text/);
  });

  it("the Voice entry says a phone or tablet can still ask out loud, and gets the reply written out", () => {
    render(<ColophonPage />);

    const text = voiceEntry().textContent ?? "";
    expect(text).toMatch(/on a phone or tablet you can still ask out loud, and I write the answer out/);
  });

  it("the Voice entry says spoken replies are made on your device and their audio never touches a server", () => {
    render(<ColophonPage />);

    const text = voiceEntry().textContent ?? "";
    expect(text).toMatch(/Spoken replies are made on your device/);
    expect(text).toMatch(/their audio never touches a server/);
    expect(text).toMatch(/Kokoro-82M, an open text-to-speech model \(Apache-2\.0\), runs in your browser on WebGPU/);
    expect(text).toMatch(/It speaks as am_puck, one of Kokoro’s stock voices/);
  });

  it("the Voice entry says the voice is downloaded once from Hugging Face, 172 MB, and kept in your browser’s cache", () => {
    render(<ColophonPage />);

    const text = voiceEntry().textContent ?? "";
    expect(text).toMatch(/downloaded once from Hugging Face \(172 MB\) and kept in your browser’s cache/);
    expect(text).toMatch(/on mobile data or Save-Data I ask first/);
    expect(text).not.toMatch(/on a phone I ask first/);
    expect(text).toMatch(/without WebGPU it stays as text/);
  });

  it("the Voice entry closes on the phones and tablets it is untested on, and invites a laptop", () => {
    render(<ColophonPage />);

    const text = voiceEntry().textContent ?? "";
    expect(text).toMatch(/Other phones and tablets are untested/);
    expect(text).toMatch(/Want to hear me\? Ask me out loud on a laptop\./);
  });

  it("the Voice entry tells the patch story: NaN silence from overflowing averages, the crackle, and 326 MB too big for the iPhone", () => {
    render(<ColophonPage />);

    const text = voiceEntry().textContent ?? "";
    expect(text).toMatch(/filled the audio with NaN, which plays as silence/);
    expect(text).toMatch(/My copy runs those averages in full precision/);
    expect(text).toMatch(/crackle like a bad phone line/);
    expect(text).toMatch(/326 MB, ran the iPhone out of memory/);
    expect(text).toMatch(/the patched one, at 172 MB, is the middle path/);
  });

  it("the Voice entry links the patched model on Hugging Face, in a new tab", () => {
    render(<ColophonPage />);

    const link = within(voiceEntry()).getByRole("link", { name: "Hugging Face" });
    expect(link).toHaveAttribute("href", "https://huggingface.co/tituslhy/Kokoro-82M-v1.0-ONNX-webgpu");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("the Voice entry claims no speed and no percentage", () => {
    render(<ColophonPage />);

    const text = voiceEntry().textContent ?? "";
    expect(text).not.toMatch(/\d\s*×|real time|%/);
  });

  it("guardrails has a row saying spoken replies are made on your device, and only a spoken question is spoken back", () => {
    render(<ColophonPage />);

    const section = screen.getByRole("heading", { level: 2, name: /guardrails/i }).closest("section")!;
    const rows = within(within(section).getByRole("table")).getAllByRole("row").map((r) => Array.from((r as HTMLTableRowElement).cells).map((c) => c.textContent));
    expect(rows).toContainEqual([
      "Spoken replies made on your device; only a question you spoke is spoken back",
      "Audio sent to a server; a typed question read aloud",
    ]);
  });
});

describe("ColophonPage topics copy", () => {
  it("walkthrough calls search_writing with a list of topics", () => {
    render(<ColophonPage />);

    expect(document.body.textContent ?? "").toMatch(/search_writing\(\[/);
  });

  it("reading in pages says three at a time", () => {
    render(<ColophonPage />);

    expect(document.body.textContent ?? "").toMatch(/three at a time/i);
  });

  it("guardrails row says at most ten articles a reply", () => {
    render(<ColophonPage />);

    const section = screen.getByRole("heading", { level: 2, name: /guardrails/i }).closest("section")!;
    const rows = within(within(section).getByRole("table")).getAllByRole("row").map((r) => r.textContent ?? "");
    expect(rows.some((text) => /at most ten articles/i.test(text))).toBe(true);
    expect(rows.some((text) => /at most (four|six) articles|at (four|six) articles/i.test(text))).toBe(false);
  });
});

describe("ColophonPage three tools and themes", () => {
  it("stack section says Four tools, not Three tools", () => {
    render(<ColophonPage />);

    const text = document.body.textContent ?? "";
    expect(text).toMatch(/Four tools/);
    expect(text).not.toMatch(/Three tools/);
    expect(text).not.toMatch(/Two tools/);
  });

  it("stack section names A2UI v1.0 (Google)", () => {
    render(<ColophonPage />);

    expect(document.body.textContent ?? "").toMatch(/A2UI v1\.0 \(Google\)/);
  });

  it("has a Reading by theme paragraph", () => {
    render(<ColophonPage />);

    expect(document.body.textContent ?? "").toMatch(/Reading by theme/i);
  });

  it("the Jev rank step says the three best go on, not two", () => {
    render(<ColophonPage />);

    const text = document.body.textContent ?? "";
    expect(text).toMatch(/three best go on/i);
    expect(text).not.toMatch(/two best/i);
  });
});

describe("ColophonPage does not name BYOA", () => {
  it("does not render BYOA anywhere on the page", () => {
    render(<ColophonPage />);

    expect(document.body.textContent ?? "").not.toMatch(/BYOA/);
  });
});

describe("ColophonPage theme count", () => {
  it("never states a theme count no script produced", () => {
    render(<ColophonPage />);

    expect(document.body.textContent ?? "").not.toMatch(/\b(about|around|roughly)?\s*(eight|8)\s+themes\b/i);
  });
});

describe("ColophonPage four kinds of question", () => {
  const GUARDRAILS_Q = "What have you written about guardrails?";
  const LITELLM_Q = "How do I use LiteLLM, Helm and Nginx?";
  const BROAD_Q = "How would you design production-ready agents?";
  const LANGGRAPH_Q = "Have you used LangGraph?";

  function block(): HTMLElement {
    render(<ColophonPage />);
    const heading = screen.getByText(/four kinds of question/i);
    return (heading.closest("section") ?? document.body) as HTMLElement;
  }

  it("lists four kinds of question with their route", () => {
    const section = block();
    const text = section.textContent ?? "";

    expect(text).toMatch(/Four kinds of question/i);
    expect(text).toContain(GUARDRAILS_Q);
    expect(text).toContain(LITELLM_Q);
    expect(text).toContain(BROAD_Q);
    expect(text).toContain(LANGGRAPH_Q);
    expect(text).toContain('search_writing(["LiteLLM", "Helm", "Nginx"])');
  });

  it("the production-ready row says GPT splits it and opens each part with its own read_writing call, with no search", () => {
    const section = block();
    const cell = within(section).getByText(BROAD_Q);
    const row = cell.closest("tr") ?? cell.parentElement!;

    expect(row.textContent ?? "").toMatch(/No search/);
    expect(row.textContent ?? "").toMatch(/GPT splits it into parts/);
    expect(row.textContent ?? "").toMatch(/opens each part with its own read_writing call/);
  });

  it("the LangGraph row gives my record first, then search_writing", () => {
    const section = block();
    const cell = within(section).getByText(LANGGRAPH_Q);
    const row = cell.closest("tr") ?? cell.parentElement!;
    const text = row.textContent ?? "";

    expect(text).toMatch(/My record first/);
    expect(text.indexOf("My record first")).toBeLessThan(text.indexOf("search_writing"));
  });
});

describe("ColophonPage LiteLLM route is one call", () => {
  it("the LiteLLM row says it is one call with three searches inside it", () => {
    render(<ColophonPage />);
    const heading = screen.getByText(/four kinds of question/i);
    const section = (heading.closest("section") ?? document.body) as HTMLElement;
    const cell = within(section).getByText("How do I use LiteLLM, Helm and Nginx?");
    const row = cell.closest("tr") ?? cell.parentElement!;

    expect(row.textContent ?? "").toMatch(/one call/i);
    expect(row.textContent ?? "").toMatch(/three searches inside it/i);
  });
});

describe("ColophonPage names each Jev operation", () => {
  it("walkthrough names the Jev operation at each Jev step", () => {
    render(<ColophonPage />);
    const text = document.body.textContent ?? "";

    expect(text).toContain("Jev filter (noul)");
    expect(text).toContain("Jev rank (score)");
    expect(text).toContain("Jev sections (score)");
  });
});

describe("ColophonPage used-my-record row", () => {
  beforeEach(() => {
    jest.mocked(loadScorecard).mockReturnValue(null);
  });

  it("renders the Used my record row with its percent when recordAccuracy is a number", () => {
    jest.mocked(loadScorecard).mockReturnValue({ ...scorecard, recordAccuracy: 0.75 });
    render(<ColophonPage />);

    const section = screen.getByRole("heading", { name: /how it.s tested/i }).closest("section") as HTMLElement;
    const label = within(section).getByText("Used my record");
    const cell = label.closest("div") as HTMLElement;

    expect(within(cell).getByText("75%")).toBeInTheDocument();
    expect(within(cell).getByText("Experience questions answered with when and where I used it")).toBeInTheDocument();
  });

  it("places the Used my record row before Abstain accuracy", () => {
    jest.mocked(loadScorecard).mockReturnValue({ ...scorecard, recordAccuracy: 0.5 });
    render(<ColophonPage />);

    const labels = Array.from(document.querySelectorAll("dt")).map((dt) => dt.textContent ?? "");
    expect(labels.indexOf("Used my record")).toBeGreaterThanOrEqual(0);
    expect(labels.indexOf("Used my record")).toBe(labels.indexOf("Abstain accuracy") - 1);
  });

  it("shows 0% and 100% for the extremes rather than dropping the row", () => {
    const rowFor = (value: number) => {
      jest.mocked(loadScorecard).mockReturnValue({ ...scorecard, recordAccuracy: value });
      const view = render(<ColophonPage />);
      const cell = screen.getByText("Used my record").closest("div") as HTMLElement;
      return { cell, unmount: view.unmount };
    };

    const zero = rowFor(0);
    expect(within(zero.cell).getByText("0%")).toBeInTheDocument();
    zero.unmount();

    const one = rowFor(1);
    expect(within(one.cell).getByText("100%")).toBeInTheDocument();
    one.unmount();
  });

  it("is absent when recordAccuracy is null, and the rest of the scorecard still renders", () => {
    jest.mocked(loadScorecard).mockReturnValue({ ...scorecard, recordAccuracy: null });
    render(<ColophonPage />);

    expect(screen.queryByText("Used my record")).not.toBeInTheDocument();
    expect(screen.getByText("Abstain accuracy")).toBeInTheDocument();
    expect(screen.getByText("Recall")).toBeInTheDocument();
  });
});

// A small recording: one search, one answer. The page only needs its shape; the panel's behaviour is tested in TryIt.test.tsx.
const recording: Recording = {
  id: "search",
  question: "Have you used LangChain and LangGraph?",
  recordedAt: "2026-11-24T08:00:00.000Z",
  models: { gpt: "gpt-6-luna", jev: "jev-1" },
  totalMs: 3000,
  spans: [
    { id: 0, parent: null, name: "copilot-chat", kind: "chain", start: 0, end: 3000, inputs: {}, outputs: {} },
    {
      id: 1,
      parent: 0,
      name: "gpt round 1",
      kind: "llm",
      start: 0,
      end: 500,
      inputs: { question: "Have you used LangChain and LangGraph?", tools: ["search_writing"] },
      outputs: { calls: [{ name: "search_writing", arguments: { topics: ["LangChain"], more: false } }], text: "" },
    },
    {
      id: 2,
      parent: 0,
      name: "search_writing",
      kind: "tool",
      start: 500,
      end: 1500,
      inputs: { topics: ["LangChain"], more: false },
      outputs: { articles: [{ n: 1, title: "Agents with LangGraph", url: "https://medium.com/@tituslhy/agents", published: "2025-03-01" }] },
    },
    {
      id: 3,
      parent: 0,
      name: "gpt round 2",
      kind: "llm",
      start: 1500,
      end: 3000,
      inputs: { toolResults: 1, tools: [] },
      outputs: { calls: [], text: "Yes." },
    },
  ],
  answer: "Yes.",
  actions: [],
  sources: [],
};

const TRY_IT_REGION = "Try it: a recorded reply, replayed";
const WALKTHROUGH_STAGE = "The request clears the origin check, the rate limit and the size limits before any model sees it.";
const STILL_CAPTION = "One question: “What have you written about guardrails?”";

describe("ColophonPage with a recorded reply (TryIt branch)", () => {
  beforeEach(() => {
    jest.mocked(loadScorecard).mockReturnValue(null);
    jest.mocked(loadColophonTraces).mockReturnValue([recording]);
  });

  it("loads the recordings from the trace loader", () => {
    render(<ColophonPage />);

    expect(loadColophonTraces).toHaveBeenCalled();
  });

  it("renders the Try it panel before the anatomy section, not inside it", () => {
    render(<ColophonPage />);

    const anatomy = screen.getByRole("heading", { level: 2, name: /anatomy of a reply/i }).closest("section")!;
    const panel = screen.getByRole("region", { name: TRY_IT_REGION });
    expect(anatomy.contains(panel)).toBe(false);
    expect(panel.compareDocumentPosition(anatomy) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "▶ Watch a real reply" })).toBeInTheDocument();
  });

  it("says the stage above replays a real reply in the anatomy intro", () => {
    render(<ColophonPage />);

    const anatomy = screen.getByRole("heading", { level: 2, name: /anatomy of a reply/i }).closest("section")!;
    expect(within(anatomy).getByText(/The stage above replays a real reply/)).toBeInTheDocument();
  });

  it("says nothing here calls a model", () => {
    render(<ColophonPage />);

    expect(screen.getByText(/Nothing there calls a model\./)).toBeInTheDocument();
  });

  it("drops the walkthrough list and its one-question caption", () => {
    render(<ColophonPage />);

    expect(screen.queryByText(WALKTHROUGH_STAGE)).not.toBeInTheDocument();
    expect(screen.queryByText(STILL_CAPTION)).not.toBeInTheDocument();
  });

  it("draws the diagram on the stage inside the panel, in both SVGs", () => {
    render(<ColophonPage />);

    const panel = screen.getByRole("region", { name: TRY_IT_REGION });
    expect(panel.querySelectorAll("figure.reply-stage")).toHaveLength(1);
    expect(panel.querySelectorAll('svg[role="img"]')).toHaveLength(2);
  });

  it("keeps the rest of the anatomy copy: four kinds of question and reading in pages", () => {
    render(<ColophonPage />);

    expect(screen.getByText(/four kinds of question/i)).toBeInTheDocument();
    expect(screen.getByText(/reading in pages/i)).toBeInTheDocument();
  });

  it("the panel's first chip is the recorded question, pressed", () => {
    render(<ColophonPage />);

    const panel = screen.getByRole("region", { name: TRY_IT_REGION });
    expect(within(panel).getByRole("button", { name: recording.question, pressed: true })).toBeInTheDocument();
  });
});

describe("ColophonPage without a recorded reply (static branch)", () => {
  beforeEach(() => {
    jest.mocked(loadScorecard).mockReturnValue(null);
    jest.mocked(loadColophonTraces).mockReturnValue(null);
  });

  it("renders the still diagram and the walkthrough list, and no Try it panel", () => {
    render(<ColophonPage />);

    expect(screen.queryByRole("region", { name: TRY_IT_REGION })).not.toBeInTheDocument();
    expect(screen.getByText(WALKTHROUGH_STAGE)).toBeInTheDocument();
    expect(screen.getByText(STILL_CAPTION)).toBeInTheDocument();
    expect(screen.queryByText(/Nothing here calls a model/)).not.toBeInTheDocument();
  });

  it("renders the still diagram with no replay state on its boxes", () => {
    const { container } = render(<ColophonPage />);

    expect(container.querySelectorAll('svg[role="img"]')).toHaveLength(2);
    expect(container.querySelectorAll("[data-state]")).toHaveLength(0);
  });
});

describe("ColophonPage short version", () => {
  beforeEach(() => {
    jest.mocked(loadScorecard).mockReturnValue(null);
    jest.mocked(loadColophonTraces).mockReturnValue(null);
  });

  it("sets the short version as plain text, with no drop cap", () => {
    render(<ColophonPage />);

    const text = screen.getByText(/It speaks as me, from the same data/);
    expect(text.tagName).toBe("P");
    expect(text.childElementCount).toBe(0);
  });
});

describe("ColophonPage MCP section (#mcp)", () => {
  const MCP_TITLE = "My writing, inside your agent";

  function mcpSection(): HTMLElement {
    const section = document.getElementById("mcp");
    if (!section) throw new Error("no element with id mcp");
    return section;
  }

  beforeEach(() => {
    jest.mocked(loadScorecard).mockReturnValue(null);
    jest.mocked(loadColophonTraces).mockReturnValue(null);
  });

  it("is a section with the stable id mcp, headed by its title", () => {
    render(<ColophonPage />);

    const section = mcpSection();
    expect(section.tagName).toBe("SECTION");
    expect(within(section).getByRole("heading", { level: 2 }).textContent).toContain(MCP_TITLE);
  });

  it("sits after Recruiter mode and before What it won’t do, with no scorecard", () => {
    render(<ColophonPage />);

    const titles = sectionTitles().map((h) => h.slice(2));
    expect(titles.indexOf(MCP_TITLE)).toBeGreaterThan(titles.indexOf("Recruiter mode"));
    expect(titles.indexOf("What it won’t do")).toBeGreaterThan(titles.indexOf(MCP_TITLE));
  });

  it("sits after Recruiter mode, before How it’s tested, and How it’s tested before What it won’t do, with a scorecard", () => {
    jest.mocked(loadScorecard).mockReturnValue(scorecard);
    render(<ColophonPage />);

    const titles = sectionTitles().map((h) => h.slice(2));
    expect(titles.indexOf(MCP_TITLE)).toBeGreaterThan(titles.indexOf("Recruiter mode"));
    expect(titles.indexOf("How it’s tested")).toBeGreaterThan(titles.indexOf(MCP_TITLE));
    expect(titles.indexOf("What it won’t do")).toBeGreaterThan(titles.indexOf("How it’s tested"));
  });

  it("names MCP and the Model Context Protocol, and spells out the Model Context Protocol only once on the page", () => {
    render(<ColophonPage />);

    const section = mcpSection();
    expect(section.textContent).toMatch(/\bMCP\b/);
    expect(section.textContent).toContain("Model Context Protocol");
    const occurrences = (document.body.textContent ?? "").split("Model Context Protocol").length - 1;
    expect(occurrences).toBe(1);
  });

  it("says it is a read-only server for my articles that needs a key", () => {
    render(<ColophonPage />);

    const text = mcpSection().textContent ?? "";
    expect(text).toMatch(/read-only/);
    expect(text).toMatch(/needs a key/);
  });

  it("links to the MCP page with a How to connect it link, in amber and underlined", () => {
    render(<ColophonPage />);

    const link = within(mcpSection()).getByRole("link", { name: "How to connect it →" });
    expect(link).toHaveAttribute("href", MCP_PATH);
    expect(link).toHaveAttribute("href", "/colophon/mcp");
    expect(link).toHaveClass("text-amber");
    expect(link).toHaveClass("underline");
  });

  it("links to the A2A page with the Ask my agent over A2A link, inside the mcp section", () => {
    render(<ColophonPage />);

    const link = within(mcpSection()).getByRole("link", { name: "Ask my agent over A2A →" });
    expect(link).toHaveAttribute("href", A2A_PATH);
    expect(link).toHaveAttribute("href", "/colophon/a2a");
  });

  it("has no copy buttons, no rows and no code: the URL, setup commands and client config live on the MCP page", () => {
    render(<ColophonPage />);

    const section = mcpSection();
    expect(within(section).queryAllByRole("button")).toHaveLength(0);
    expect(section.querySelectorAll("pre, code")).toHaveLength(0);
    expect(section.querySelectorAll("ul, ol, table")).toHaveLength(0);
  });

  it("has no server URL, setup command or client config anywhere in the section", () => {
    render(<ColophonPage />);

    const text = mcpSection().textContent ?? "";
    expect(text).not.toContain(MCP_URL);
    expect(text).not.toContain("/api/mcp");
    expect(text).not.toContain("claude mcp add");
    expect(text).not.toContain("mcpServers");
  });

  it("has no Limits or Privacy rows and no rate promise in the section", () => {
    render(<ColophonPage />);

    const section = mcpSection();
    expect(within(section).queryByRole("heading", { name: /limits|privacy/i })).toBeNull();
    const text = section.textContent ?? "";
    expect(text).not.toContain("20 requests");
    expect(text).not.toContain("10 new searches");
  });

  it("has no exclamation marks and no emoji", () => {
    render(<ColophonPage />);

    const text = mcpSection().textContent ?? "";
    expect(text).not.toContain("!");
    // Emoji are astral characters (surrogate pairs) or in the dingbat block; no u-flag needed for the target.
    expect(text).not.toMatch(/[\uD800-\uDFFF]|[☀-➿]/);
  });

  it("the stack section names mcp-handler", () => {
    render(<ColophonPage />);

    const stack = screen.getByRole("heading", { level: 2, name: /stack/i }).closest("section") as HTMLElement;
    expect(stack.textContent).toContain("mcp-handler");
  });

  it("the won’t-do list says it never chats over MCP", () => {
    render(<ColophonPage />);

    const section = screen.getByRole("heading", { level: 2, name: /what it won[’']t do/i }).closest("section") as HTMLElement;
    expect(within(section).getByText(/^Chat or answer over MCP/)).toBeInTheDocument();
  });

  it("the won’t-do MCP item says it writes no answer, that search uses Jev, and never that it calls a model", () => {
    render(<ColophonPage />);

    const section = screen.getByRole("heading", { level: 2, name: /what it won[’']t do/i }).closest("section") as HTMLElement;
    const item = within(section).getByText(/^Chat or answer over MCP/).textContent ?? "";
    expect(item).toMatch(/^Chat or answer over MCP/);
    expect(item).not.toContain("calls a model");
    expect(item).toContain("Jev");
  });
});

describe("ColophonPage tab row and MCP pointers", () => {
  beforeEach(() => {
    jest.mocked(loadScorecard).mockReturnValue(null);
  });

  it("renders the Ask Titus page tabs with How it works as the current page", () => {
    render(<ColophonPage />);

    const nav = screen.getByRole("navigation", { name: "Ask Titus pages" });
    expect(within(nav).getByRole("link", { name: "How it works" })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: "As an MCP" })).toHaveAttribute("href", MCP_PATH);
    expect(within(nav).getByRole("link", { name: "As an MCP" })).not.toHaveAttribute("aria-current");
  });

  it("points to the MCP page under the reply diagram when there are no recorded replies", () => {
    jest.mocked(loadColophonTraces).mockReturnValue(null);
    render(<ColophonPage />);

    const link = screen.getByRole("link", { name: "Ask Titus as an MCP →" });
    expect(link).toHaveAttribute("href", MCP_PATH);
    expect(link.closest("#mcp")).toBeNull();
  });

  it("points to the MCP page under the Try it panel when there is a recorded reply", () => {
    jest.mocked(loadColophonTraces).mockReturnValue([recording]);
    render(<ColophonPage />);

    const panel = screen.getByRole("region", { name: TRY_IT_REGION });
    const link = screen.getByRole("link", { name: "Ask Titus as an MCP →" });
    expect(link).toHaveAttribute("href", MCP_PATH);
    expect(link.closest("#mcp")).toBeNull();
    // Placed just after the Try it panel, not inside it.
    expect(panel.contains(link)).toBe(false);
    expect(panel.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe.each([
  ["without recorded replies", null],
  ["with a recorded reply", [recording]],
] as const)("ColophonPage has no MCP URL or setup anywhere, %s", (_label, traces) => {
  beforeEach(() => {
    jest.mocked(loadScorecard).mockReturnValue(null);
    jest.mocked(loadColophonTraces).mockReturnValue(traces as Recording[] | null);
  });

  it.each(["MCP_URL", "/api/mcp", "claude mcp add", "mcpServers"])("never shows %s in the page text or markup", (needle) => {
    const { container } = render(<ColophonPage />);

    const probe = needle === "MCP_URL" ? MCP_URL : needle;
    expect(container.textContent ?? "").not.toContain(probe);
    expect(container.innerHTML).not.toContain(probe);
    expect(document.body.textContent ?? "").not.toContain(probe);
  });

  it("keeps the MCP page link as the only way to the server", () => {
    const { container } = render(<ColophonPage />);

    expect(container.querySelectorAll(`a[href="${MCP_PATH}"]`).length).toBeGreaterThan(0);
    expect(container.innerHTML).not.toMatch(/href="[^"]*\/api\/mcp/);
  });
});

