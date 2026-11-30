/**
 * Adds the Medium posts the site doesn't have yet, from my RSS feed (the 10 latest).
 *
 *   npm run articles:sync                                  # fetch the feed, draft and save what's new
 *   npm run articles:sync -- --feed saved-feed.xml         # read a saved feed instead (no network)
 *   npm run articles:sync -- --pretend-new <slug>          # practice: treat that existing article as new
 *   npm run articles:sync -- --summary pr.md --title t.txt --status s.txt   # what the workflow reads back
 *
 * Needs OPENAI_API_KEY only when there is something to draft. Run by
 * .github/workflows/articles-sync.yml, which opens a PR: merging it approves the drafted notes.
 * Exit codes: 0 (added something, nothing new, or the OpenAI budget is used up: see --status), 1 (anything else).
 */
import OpenAI from "openai";
import { join } from "node:path";
import { assignThemes, draftNote, draftSectionNotes } from "./articles/draft";
import { FEED_URL } from "./articles/feed";
import { runSyncCli } from "./articles/sync-cli";
import { startTracing, type Tracing } from "./articles/tracing";

const USER_AGENT = "IntroducingTitus articles sync (+https://introducing-titus.vercel.app)";

const argv = process.argv.slice(2);
let tracing: Tracing | undefined;

runSyncCli({
  argv,
  contentDir: join(process.cwd(), "content"),
  fetchFeedXml: async () => {
    const response = await fetch(FEED_URL, { headers: { "User-Agent": USER_AGENT } });
    return { status: response.status, text: await response.text() };
  },
  makeDrafter: () => {
    if (!process.env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY is needed to draft the notes for a new post.");
    // LangSmith traces, only when LANGSMITH_TRACING_V2 and LANGSMITH_API_KEY are set; otherwise the plain client.
    tracing = startTracing(new OpenAI(), { practice: argv.includes("--pretend-new"), log: (message) => console.warn(message) });
    const openai = tracing.openai;
    return {
      note: (a) => draftNote(openai, a),
      sections: (a, sections, keys) => draftSectionNotes(openai, a, sections, keys),
      theme: (a, themes) => assignThemes(openai, a, themes),
      around: tracing.around,
    };
  },
  log: (message) => console.log(message),
  error: (message) => console.error(`✗ ${message}`),
}).then(
  async (code) => {
    await tracing?.flush(); // bounded, and never throws or changes the exit code
    process.exit(code);
  },
  async (err) => {
    console.error(`✗ ${err instanceof Error ? err.message : String(err)}`);
    await tracing?.flush();
    process.exit(1);
  }
);
