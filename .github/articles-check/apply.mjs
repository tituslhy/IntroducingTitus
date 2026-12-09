// Runs after the checker (the checker never runs this). Writes the checker's corrected notes into the content
// files, so the PR carries the fix instead of a to-do. Only what the checker flagged changes, and only when:
//   - the slug is one this run asked about, and both content files hold it with the same text for that note;
//   - `where` is "summary" or one of the article's section headings;
//   - the words the checker quotes (`note_says`) really are in that note, so the fix lands on the note it read;
//   - the fix is plain text: one line, 1-800 characters, no markup, and different from the note;
//   - no earlier finding this run already changed that note (each fix is a whole note written from the original,
//     so a second one would undo the first).
// Anything else stays a suggestion in the comment, with the reason.
//
// Env: STRUCTURED (the checker's answer), SLUGS (comma-separated), CONTENT (default content/),
//      OUT (where to write the per-finding results for report.sh).
// Prints applied=<n> for $GITHUB_OUTPUT. Never exits non-zero for a bad answer: report.sh says what happened.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const contentDir = process.env.CONTENT || "content";
const out = process.env.OUT;
const slugs = new Set((process.env.SLUGS || "").split(",").map((s) => s.trim()).filter(Boolean));

const notesPath = join(contentDir, "article-notes.json");
const articlesPath = join(contentDir, "articles.json");

const MAX = 800;
const write = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + "\n");

/** Parse a content file, refusing one that wouldn't round-trip: rewriting it would touch more than the notes. */
function load(path) {
  const raw = readFileSync(path, "utf8");
  const data = JSON.parse(raw);
  if (JSON.stringify(data, null, 2) + "\n" !== raw) throw new Error(`${path} isn't in the expected format`);
  return data;
}

function finish(results, applied) {
  if (out) writeFileSync(out, JSON.stringify(results));
  console.log(`applied=${applied}`);
}

let answer;
try {
  answer = JSON.parse(process.env.STRUCTURED || "");
} catch {
  finish({}, 0);
  process.exit(0);
}
if (!answer || !Array.isArray(answer.articles)) {
  finish({}, 0);
  process.exit(0);
}

let notes, articles;
try {
  notes = load(notesPath);
  articles = load(articlesPath);
  if (!Array.isArray(articles) || typeof notes !== "object" || notes === null || Array.isArray(notes)) {
    throw new Error("unexpected shape");
  }
} catch (err) {
  const reason = `the content files couldn't be edited safely (${err.message})`;
  const results = {};
  for (const a of answer.articles) {
    if (a && typeof a.slug === "string") {
      results[a.slug] = (Array.isArray(a.findings) ? a.findings : []).map(() => ({ status: "suggested", reason }));
    }
  }
  finish(results, 0);
  process.exit(0);
}

const results = {};
let applied = 0;
const changed = new Set(); // slug + note already fixed this run

for (const a of answer.articles) {
  if (!a || typeof a.slug !== "string") continue;
  const findings = Array.isArray(a.findings) ? a.findings : [];
  const entry = notes[a.slug];
  const article = articles.find((x) => x.slug === a.slug);
  results[a.slug] = findings.map((f) => {
    const no = (reason) => ({ status: "suggested", reason });
    if (!slugs.has(a.slug)) return no("this run wasn't asked to check that article");
    if (!entry || !article) return no("the article isn't in both content files");
    if (!f || typeof f.where !== "string") return no("the answer didn't say which note");

    const isSummary = f.where === "summary";
    if (!isSummary && !(entry.sections && Object.hasOwn(entry.sections, f.where))) {
      return no("no note has that heading");
    }
    const key = JSON.stringify([a.slug, f.where]);
    if (changed.has(key)) return no("another correction already changed that note");
    const current = isSummary ? entry.summary : entry.sections[f.where];
    const copy = isSummary ? article.summary : article.sectionNotes?.[f.where];
    if (typeof current !== "string" || current !== copy) return no("the two content files disagree on that note");

    const fix = typeof f.fix === "string" ? f.fix.trim() : "";
    if (!fix) return no("no corrected note was given");
    if (fix.length > MAX) return no(`the corrected note is over ${MAX} characters`);
    if (/[\r\n\u0000-\u001f<>`]/.test(fix)) return no("the corrected note isn't plain one-line text");
    if (fix === current) return no("the corrected note is the same as the note");
    const quoted = typeof f.note_says === "string" ? f.note_says.trim() : "";
    if (!quoted || !current.includes(quoted)) return no("the words it quoted aren't in that note");

    if (isSummary) {
      entry.summary = fix;
      article.summary = fix;
    } else {
      entry.sections[f.where] = fix;
      article.sectionNotes[f.where] = fix;
    }
    applied += 1;
    changed.add(key);
    return { status: "fixed", before: current, after: fix };
  });
}

if (applied > 0) {
  write(notesPath, notes);
  write(articlesPath, articles);
}
finish(results, applied);
