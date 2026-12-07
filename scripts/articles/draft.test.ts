import { capSentencesByWords, SECTION_NOTE_MAX_WORDS, SECTION_NOTE_MIN_WORDS, sectionNoteWords, trimToSentences } from "./draft";

// draft.ts imports MODEL from lib/copilot-loop, which pulls in the OpenAI loop. The pure helpers under test never use it.
jest.mock("../../lib/copilot-loop", () => ({ MODEL: "gpt-6-luna" }));

describe("sectionNoteWords", () => {
  it("exports the bounds the note budget is clamped to", () => {
    expect(SECTION_NOTE_MIN_WORDS).toBe(35);
    expect(SECTION_NOTE_MAX_WORDS).toBe(100);
  });

  it.each([
    ["zero characters", 0],
    ["a negative length", -500],
  ])("clamps %s up to the minimum", (_label, chars) => {
    expect(sectionNoteWords(chars)).toBe(SECTION_NOTE_MIN_WORDS);
  });

  it("gives the minimum for a short section (500 chars is 12.5 words, rounded up to 13, then clamped to 35)", () => {
    expect(sectionNoteWords(500)).toBe(35);
  });

  it("holds the 35-word floor up to 1,400 characters, then gives 25 words per 1,000 characters", () => {
    expect(sectionNoteWords(1000)).toBe(35);
    expect(sectionNoteWords(1400)).toBe(35);
    expect(sectionNoteWords(1600)).toBe(40);
    expect(sectionNoteWords(2000)).toBe(50);
    expect(sectionNoteWords(3000)).toBe(75);
  });

  it("clamps long sections at the maximum", () => {
    expect(sectionNoteWords(4000)).toBe(100);
    expect(sectionNoteWords(10000)).toBe(SECTION_NOTE_MAX_WORDS);
    expect(sectionNoteWords(1_000_000)).toBe(SECTION_NOTE_MAX_WORDS);
  });

  it("never goes below the minimum or above the maximum", () => {
    for (let chars = -2000; chars <= 20000; chars += 137) {
      const words = sectionNoteWords(chars);
      expect(words).toBeGreaterThanOrEqual(SECTION_NOTE_MIN_WORDS);
      expect(words).toBeLessThanOrEqual(SECTION_NOTE_MAX_WORDS);
    }
  });

  it("grows monotonically with section length", () => {
    const budgets = Array.from({ length: 200 }, (_, i) => sectionNoteWords(i * 100));
    for (let i = 1; i < budgets.length; i++) expect(budgets[i]).toBeGreaterThanOrEqual(budgets[i - 1]);
  });

  it("returns an integer", () => {
    for (const chars of [1234, 2777, 3501, 9999]) expect(Number.isInteger(sectionNoteWords(chars))).toBe(true);
  });
});

describe("trimToSentences", () => {
  describe("within the limit", () => {
    it("returns text already under the limit, trimmed", () => {
      expect(trimToSentences("  Short one.  ", 100)).toBe("Short one.");
    });

    it("returns text exactly at the limit unchanged", () => {
      const text = "Exactly ten"; // 11 chars
      expect(trimToSentences(text, 11)).toBe(text);
    });
  });

  describe("sentence boundaries", () => {
    it("cuts at the last whole sentence that fits", () => {
      expect(trimToSentences("First one. Second one. Third one here.", 25)).toBe("First one. Second one.");
    });

    it("keeps a sentence that ends exactly at the limit", () => {
      expect(trimToSentences("Alpha beta. Gamma delta epsilon.", 11)).toBe("Alpha beta.");
    });

    it("treats '?' as a sentence end", () => {
      expect(trimToSentences("Is it fast? Yes it is. Really!", 21)).toBe("Is it fast?");
    });

    it("treats '!' as a sentence end", () => {
      expect(trimToSentences("Wow! That was long text here", 15)).toBe("Wow!");
    });

    it("picks the latest boundary of mixed punctuation", () => {
      expect(trimToSentences("Is it fast? Yes it is. Really!", 22)).toBe("Is it fast? Yes it is.");
    });

    it("does not treat a decimal point as a sentence end", () => {
      expect(trimToSentences("Version 3.5 shipped. Next", 20)).toBe("Version 3.5 shipped.");
      // Limit 10 cuts inside "3.5": the "." there must not count, so this is a word cut.
      expect(trimToSentences("Version 3.5 shipped. Next", 10)).toBe("Version…");
    });

    it("does not treat a decimal as an end when no sentence fits", () => {
      expect(trimToSentences("Version 3.5 shipped in May.", 26)).toBe("Version 3.5 shipped in…");
    });
  });

  describe("single long sentence", () => {
    const text = "The quick brown fox jumps over the lazy dog without stopping";

    it("cuts at the last whole word and appends an ellipsis", () => {
      expect(trimToSentences(text, 26)).toBe("The quick brown fox jumps…");
    });

    it("keeps the word that ends exactly at the limit when a space follows it", () => {
      // "The quick brown fox jumps over" is 30 chars; the space at index 30 is within maxChars + 1.
      expect(trimToSentences(text, 30)).toBe("The quick brown fox jumps over…");
    });

    it("never cuts mid-word", () => {
      // Below the first word's length there is no whole word to cut at, so only limits that reach a space are checked.
      for (let limit = text.indexOf(" ") + 1; limit < text.length; limit++) {
        const out = trimToSentences(text, limit);
        const body = out.endsWith("…") ? out.slice(0, -1) : out;
        expect(text.startsWith(body)).toBe(true);
        if (out.endsWith("…")) expect(/\s/.test(text[body.length])).toBe(true);
      }
    });
  });

  describe("trailing punctuation before the ellipsis", () => {
    it("strips a trailing comma before the ellipsis", () => {
      expect(trimToSentences("alpha, beta gamma", 7)).toBe("alpha…");
    });

    it("strips a trailing semicolon before the ellipsis", () => {
      expect(trimToSentences("alpha; beta gamma", 7)).toBe("alpha…");
    });

    it("strips a trailing colon before the ellipsis", () => {
      expect(trimToSentences("alpha: beta gamma", 7)).toBe("alpha…");
    });

    it("strips a run of mixed trailing separators", () => {
      expect(trimToSentences("alpha ,, beta gamma", 9)).toBe("alpha…");
    });
  });

  describe("no spaces at all", () => {
    it("hard-cuts at the limit and appends an ellipsis", () => {
      expect(trimToSentences("abcdefghijklmnop", 5)).toBe("abcde…");
    });
  });

  describe("length bound", () => {
    it("never returns more than maxChars + 1 characters (the ellipsis)", () => {
      const samples = [
        "The quick brown fox jumps over the lazy dog without stopping",
        "alpha, beta; gamma: delta epsilon zeta eta theta",
        "Version 3.5 shipped. Next one is longer than the limit by a lot",
        "abcdefghijklmnopqrstuvwxyz",
        "Is it fast? Yes it is. Really!",
      ];
      for (const text of samples) {
        for (let limit = 0; limit <= text.length + 2; limit++) {
          expect(trimToSentences(text, limit).length).toBeLessThanOrEqual(limit + 1);
        }
      }
    });
  });

  it("cuts at a newline word boundary, not mid-word", () => {
    expect(trimToSentences("foo\nbarbaz qux", 8)).toBe("foo…");
  });

  it("cuts at a tab word boundary, not mid-word", () => {
    expect(trimToSentences("foo\tbarbaz qux", 8)).toBe("foo…");
  });
});

describe("capSentencesByWords", () => {
  it("returns text under the word limit unchanged", () => {
    expect(capSentencesByWords("One two. Three four.", 10)).toBe("One two. Three four.");
  });

  it("trims surrounding whitespace", () => {
    expect(capSentencesByWords("   One two.   ", 10)).toBe("One two.");
  });

  it("cuts after a whole sentence once the next one would exceed the limit", () => {
    expect(capSentencesByWords("One two three. Four five six. Seven eight.", 5)).toBe("One two three.");
  });

  it("keeps the sentences that fit, including several", () => {
    expect(capSentencesByWords("One two three. Four five six. Seven eight.", 6)).toBe("One two three. Four five six.");
  });

  it("keeps the first sentence even when it alone is over the limit", () => {
    expect(capSentencesByWords("One two three four five six seven. Eight.", 3)).toBe("One two three four five six seven.");
  });

  it("keeps a sentence whose running count lands exactly on the limit", () => {
    expect(capSentencesByWords("One two. Three four.", 4)).toBe("One two. Three four.");
  });

  it("drops the sentence that would take the count one word over the limit", () => {
    expect(capSentencesByWords("One two. Three four.", 3)).toBe("One two.");
  });

  it("does not split on decimals or versions", () => {
    expect(capSentencesByWords("Version 3.5 shipped in May. Next one.", 5)).toBe("Version 3.5 shipped in May.");
    expect(capSentencesByWords("Ship v3.5 today. Done.", 3)).toBe("Ship v3.5 today.");
    expect(capSentencesByWords("Ship v3.5 today. Done.", 4)).toBe("Ship v3.5 today. Done.");
  });

  it("does not split on a hyphenated model name", () => {
    expect(capSentencesByWords("Uses GPT-4o for replies. Then stops.", 4)).toBe("Uses GPT-4o for replies.");
  });

  it("ends sentences on '!' and '?' as well as '.'", () => {
    expect(capSentencesByWords("Did it work? Yes! It did.", 3)).toBe("Did it work?");
    expect(capSentencesByWords("Did it work? Yes! It did.", 4)).toBe("Did it work? Yes!");
  });

  it("treats a run of ending punctuation as one boundary", () => {
    expect(capSentencesByWords("Wait... really?! Yes.", 2)).toBe("Wait... really?!");
  });

  it("counts trailing text with no ending as a sentence", () => {
    expect(capSentencesByWords("First sentence here. Trailing words without end", 10)).toBe(
      "First sentence here. Trailing words without end",
    );
    expect(capSentencesByWords("First sentence here. Trailing words without end", 6)).toBe("First sentence here.");
  });

  it("keeps an unterminated single sentence whole even over the limit", () => {
    expect(capSentencesByWords("no ending on this one at all", 2)).toBe("no ending on this one at all");
  });

  it("returns an empty string for empty or whitespace-only input", () => {
    expect(capSentencesByWords("", 10)).toBe("");
    expect(capSentencesByWords("   ", 10)).toBe("");
  });
});
