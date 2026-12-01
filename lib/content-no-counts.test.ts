/** @jest-environment node */
import fs from "fs";
import path from "path";

// Source guard: a *_COUNT export must be derived from data, never a hand-typed numeric literal.
const COUNT_LITERAL = /export\s+const\s+\w*_COUNT\w*\s*(?::\s*[\w<>\[\]]+\s*)?=\s*-?\d/g;

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:\\])\/\/.*$/gm, "$1");
}

describe("count-literal regex", () => {
  it.each([
    ["export const FOO_COUNT = 8"],
    ["export const BAR_COUNT: number = 3"],
  ])("flags %s", (line) => {
    expect(line.match(COUNT_LITERAL)).not.toBeNull();
  });

  it.each([
    ["export const X_COUNT = articlesMeta.count"],
    ["export const ILLUMINA_SAVINGS_MILLIONS = 9"],
  ])("does not flag %s", (line) => {
    expect(line.match(COUNT_LITERAL)).toBeNull();
  });
});

describe("lib/content.ts", () => {
  it("has no *_COUNT export assigned a numeric literal", () => {
    const source = fs.readFileSync(path.join(__dirname, "content.ts"), "utf8");
    const offenders = stripComments(source).match(COUNT_LITERAL) ?? [];
    expect(offenders).toEqual([]);
  });
});
