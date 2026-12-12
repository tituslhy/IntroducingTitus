import OpenAI from "openai";
import { readFileSync } from "fs";
import { join } from "path";
import { buildSystemPrompt } from "@/lib/copilot-prompt";
import { SITE_URL } from "@/lib/content";
import { PAGE_TARGETS, PAGE_TARGET_IDS } from "@/lib/profile";
import { fitBriefSchema, sanitizeFitBrief, type FitBrief, type FitRequirement } from "@/lib/fit-brief";

// ---------------------------------------------------------------------------
// The fit-brief model call, shared by /api/fit (the recruiter card on the site)
// and the A2A agent's `fit_brief` skill. One structured-output call, not
// streamed: the brief is only useful whole, and strict JSON lets the server
// validate every claim before it's shown. Server-only (reads the prompt file
// and the profile), which is why it is not in lib/fit-brief.ts, the client's.
// ---------------------------------------------------------------------------

const MODEL = "gpt-6-luna";

const PAGE_TARGET_SET = new Set<string>(PAGE_TARGET_IDS);
const SCHEMA = fitBriefSchema(PAGE_TARGET_IDS);

let fitPromptCache: string | null = null;

function getFitPrompt(): string {
  if (fitPromptCache && process.env.NODE_ENV === "production") return fitPromptCache;
  const template = readFileSync(join(process.cwd(), "prompts", "copilot-fit-prompt.md"), "utf-8");
  fitPromptCache = buildSystemPrompt(template);
  return fitPromptCache;
}

/** Keeps a pasted closing tag from breaking out of the data block. */
export function wrapJobDescription(jd: string): string {
  const safe = jd.replace(/<\/?job_description>/gi, "");
  return `<job_description>\n${safe}\n</job_description>`;
}

/**
 * Checks `jd` (already trimmed and length-checked by the caller) against my record. Returns the sanitised brief,
 * or null when the model's output is unusable. Throws on an upstream error or when `signal` aborts.
 */
export async function runFitBrief(openai: OpenAI, jd: string, signal: AbortSignal): Promise<FitBrief | null> {
  const response = await openai.responses.create(
    {
      model: MODEL,
      // Job descriptions can be confidential: don't retain them upstream.
      store: false,
      input: [
        { role: "system", content: getFitPrompt() },
        { role: "user", content: wrapJobDescription(jd) },
      ],
      text: {
        format: { type: "json_schema", name: "fit_brief", strict: true, schema: SCHEMA },
      },
    },
    { signal }
  );

  let raw: unknown = null;
  try {
    raw = JSON.parse(response.output_text);
  } catch {
    // fall through to the null check in sanitizeFitBrief
  }
  return sanitizeFitBrief(raw, PAGE_TARGET_SET);
}

/** A brief for a caller that can't see the site: each page target becomes a full link. */
export type FitBriefWithUrls = Omit<FitBrief, "requirements"> & {
  requirements: (Omit<FitRequirement, "targets"> & { links: string[] })[];
};

const TARGET_BY_ID = new Map(PAGE_TARGETS.map((t) => [t.id, t]));

export function fitBriefWithUrls(brief: FitBrief): FitBriefWithUrls {
  return {
    ...brief,
    requirements: brief.requirements.map(({ targets, ...rest }) => ({
      ...rest,
      links: targets.flatMap((id) => {
        const target = TARGET_BY_ID.get(id);
        return target ? [`${SITE_URL}${target.path}#${target.id}`] : [];
      }),
    })),
  };
}
