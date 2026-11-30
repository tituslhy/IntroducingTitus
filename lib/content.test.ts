import articlesMeta from "@/content/articles-meta.json";
import articleThemes from "@/content/article-themes.json";
import { ARTICLE_COUNT_NUMBER, ARTICLE_COUNT_WORD, BLOCKCHAIN_ARTICLE_COUNT, CAREER_START, YEARS_EXPERIENCE, YEARS_EXPERIENCE_NUMBER, numberToWords, yearsSince } from "./content";

describe("numberToWords", () => {
  it.each([
    [0, "zero"],
    [7, "seven"],
    [13, "thirteen"],
    [19, "nineteen"],
    [20, "twenty"],
    [21, "twenty one"],
    [65, "sixty five"],
    [90, "ninety"],
    [100, "one hundred"],
    [105, "one hundred and five"],
    [110, "one hundred and ten"],
    [119, "one hundred and nineteen"],
    [200, "two hundred"],
    [999, "nine hundred and ninety nine"],
  ])("formats %i as %j", (n, words) => {
    expect(numberToWords(n)).toBe(words);
  });

  it("never hyphenates compound numbers, to match the page copy", () => {
    for (let n = 0; n <= 999; n++) {
      expect(numberToWords(n)).not.toContain("-");
    }
  });

  it.each([
    ["a negative number", -1],
    ["a number above 999", 1000],
    ["a fraction", 1.5],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
  ])("throws RangeError for %s", (_label, n) => {
    expect(() => numberToWords(n)).toThrow(RangeError);
  });
});

describe("article count constants", () => {
  it("takes the canonical count from content/articles-meta.json", () => {
    expect(ARTICLE_COUNT_NUMBER).toBe(articlesMeta.count);
  });

  it("derives the word form from the numeric count", () => {
    expect(ARTICLE_COUNT_WORD).toBe(numberToWords(articlesMeta.count));
  });
});

describe("years of experience", () => {
  it("counts from the career start, as of today", () => {
    expect(CAREER_START).toEqual({ year: 2018, month: 4 });
    expect(YEARS_EXPERIENCE_NUMBER).toBe(yearsSince(CAREER_START));
  });

  it("spells the number out for the front page", () => {
    expect(numberToWords(YEARS_EXPERIENCE_NUMBER)).toMatch(/^[a-z ]+$/);
  });

  it("derives the 'N+ years' label from the numeric value", () => {
    expect(YEARS_EXPERIENCE).toBe(`${YEARS_EXPERIENCE_NUMBER}+ years`);
  });
});

describe("yearsSince", () => {
  const START = { year: 2018, month: 4 };
  const at = (iso: string) => new Date(iso);

  it("counts whole years up to the start month of the year it reaches", () => {
    expect(yearsSince(START, at("2026-11-26T04:00:00Z"))).toBe(8);
  });

  it("is one less in the months before the start month of that year", () => {
    expect(yearsSince(START, at("2026-03-15T04:00:00Z"))).toBe(7);
    expect(yearsSince(START, at("2027-03-31T04:00:00Z"))).toBe(8);
  });

  it("gives 0 in the start month of the start year, and 0 for a start on the first of the month", () => {
    expect(yearsSince(START, at("2018-04-01T04:00:00Z"))).toBe(0);
    expect(yearsSince({ year: 2020, month: 1 }, at("2020-01-01T00:00:00Z"))).toBe(0);
  });

  it("adds the year on the 1st of the start month, in Singapore time: 15:59Z on 31 March is still 31 March there", () => {
    expect(yearsSince(START, at("2027-03-31T15:59:00Z"))).toBe(8);
  });

  it("is already 1 April in Singapore at 16:30Z on 31 March, so it is 9", () => {
    expect(yearsSince(START, at("2027-03-31T16:30:00Z"))).toBe(9);
  });

  it("uses Singapore's calendar, not UTC's: 23:30Z on 31 March is already 1 April there", () => {
    expect(yearsSince(START, at("2027-03-31T23:30:00Z"))).toBe(9);
  });

  it("is 9 from the first moment of 1 April in Singapore (00:00 UTC+8 is 16:00Z on 31 March)", () => {
    expect(yearsSince(START, at("2027-03-31T16:00:00Z"))).toBe(9);
    expect(yearsSince(START, at("2027-03-31T15:59:59.999Z"))).toBe(8);
  });

  it("uses the current date when no date is given", () => {
    expect(yearsSince(START)).toBe(yearsSince(START, new Date()));
  });
});

describe("blockchain article count", () => {
  const ARTICLES_PATH = "@/content/article-themes.json";
  type Assignments = Record<string, string[]>;

  // Re-loads lib/content with a mocked article-themes.json, so the constant is recomputed from the mocked data.
  function countWithAssignments(mutate: (assignments: Assignments) => void): number {
    const copy = JSON.parse(JSON.stringify(articleThemes)) as { assignments: Assignments };
    mutate(copy.assignments);
    let count = Number.NaN;
    jest.isolateModules(() => {
      jest.doMock(ARTICLES_PATH, () => copy);
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- isolateModules needs a synchronous load
      count = require("@/lib/content").BLOCKCHAIN_ARTICLE_COUNT;
    });
    return count;
  }

  afterEach(() => {
    jest.dontMock(ARTICLES_PATH);
    jest.resetModules();
  });

  it("matches the count computed from content/article-themes.json (not a number typed here, so a new article cannot break it)", () => {
    const computed = Object.values(articleThemes.assignments as Assignments).filter((ids) => ids[0] === "blockchain").length;
    expect(BLOCKCHAIN_ARTICLE_COUNT).toBe(computed);
  });

  it("follows the data: a new blockchain-first article raises the count by one", () => {
    const real = Object.values(articleThemes.assignments as Assignments).filter((ids) => ids[0] === "blockchain").length;
    const count = countWithAssignments((a) => {
      a["some-new-post-abc123"] = ["blockchain"];
    });
    expect(count).toBe(real + 1);
  });

  it("follows the data: reassigning a blockchain-first article away lowers the count by one", () => {
    const real = Object.values(articleThemes.assignments as Assignments).filter((ids) => ids[0] === "blockchain").length;
    let moved = "";
    const count = countWithAssignments((a) => {
      moved = Object.keys(a).find((slug) => a[slug][0] === "blockchain") ?? "";
      expect(moved).not.toBe("");
      a[moved] = ["agent-patterns"];
    });
    expect(count).toBe(real - 1);
  });

  it("does not count an article where blockchain is only the second theme", () => {
    const real = Object.values(articleThemes.assignments as Assignments).filter((ids) => ids[0] === "blockchain").length;
    const count = countWithAssignments((a) => {
      a["some-second-post-xyz789"] = ["agent-patterns", "blockchain"];
    });
    expect(count).toBe(real);
  });
});
