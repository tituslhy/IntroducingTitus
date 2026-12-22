import { Message } from "@a2a-js/sdk";
import type { A2ASkill } from "@/lib/a2a-limits";
import { MAX_JD_CHARS, MIN_JD_CHARS } from "@/lib/fit-brief";

// ---------------------------------------------------------------------------
// Small pure helpers for the A2A agent: which skill a message asks for, the
// batching of streamed text, and the Sources list under an answer.
//
// A2A has no standard "call this skill" field, so the message's shape decides:
// a data part { "jobDescription": "<text>" } is the fit brief, text is a question.
// ---------------------------------------------------------------------------

/** The longest question, as /api/chat's per-message limit. */
export const MAX_QUESTION_CHARS = 4_000;

const NOTHING_USABLE = "Send a question as text, or a job description as { jobDescription } data.";

export type RoutedMessage = { skill: "ask"; question: string } | { skill: "fit_brief"; jd: string } | { error: string };

const jobDescriptionOf = (value: unknown): string | null => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const jd = (value as { jobDescription?: unknown }).jobDescription;
  return typeof jd === "string" ? jd : null;
};

/** The job description a message carries as a data part, or null. The first data part that has one wins. */
function findJobDescription(message: Message): string | null {
  for (const part of message.parts) {
    if (part.content?.$case !== "data") continue;
    const jd = jobDescriptionOf(part.content.value);
    if (jd !== null) return jd;
  }
  return null;
}

/** Decides what a message asks for, or says why it can't be answered. Never calls a model. */
export function routeMessage(message: Message): RoutedMessage {
  const jobDescription = findJobDescription(message);
  if (jobDescription !== null) {
    const jd = jobDescription.trim();
    if (jd.length < MIN_JD_CHARS || jd.length > MAX_JD_CHARS) {
      return {
        error: `A job description must be between ${MIN_JD_CHARS} and ${MAX_JD_CHARS.toLocaleString("en-US")} characters.`,
      };
    }
    return { skill: "fit_brief", jd };
  }

  const question = message.parts
    .flatMap((part) => (part.content?.$case === "text" && part.content.value.trim() ? [part.content.value.trim()] : []))
    .join("\n");
  if (!question) return { error: NOTHING_USABLE };
  if (question.length > MAX_QUESTION_CHARS) {
    return { error: `A question can be at most ${MAX_QUESTION_CHARS.toLocaleString("en-US")} characters.` };
  }
  return { skill: "ask", question };
}

/**
 * The skill a raw JSON-RPC body will ask for, read before the SDK handles it, so the route can apply the right
 * limit. The message is read with the SDK's own codec and the same helper `routeMessage` uses, so this can't
 * disagree with the executor (a part carrying both `text` and `data` is text to both). Null for anything that
 * isn't a send, and for a send whose message can't be read: the route refuses those rather than skip the limit.
 */
export function peekSkill(body: unknown): A2ASkill | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const { method, params } = body as { method?: unknown; params?: unknown };
  if (method !== "SendMessage" && method !== "SendStreamingMessage") return null;
  const raw = (params as { message?: unknown } | null | undefined)?.message;
  if (typeof raw !== "object" || raw === null) return null;
  try {
    return findJobDescription(Message.fromJSON(raw)) !== null ? "fit_brief" : "ask";
  } catch {
    return null;
  }
}

/**
 * Collects streamed text into chunks. The SDK adds a part per artifact update rather than joining text, so
 * sending every token would make hundreds of parts: flush at `chars` characters or after `ms`, whichever first.
 */
export function createTextBatcher(
  flush: (text: string) => void,
  opts: { chars?: number; ms?: number } = {}
): { push(text: string): void; end(): string } {
  const chars = opts.chars ?? 200;
  const ms = opts.ms ?? 250;
  let buffer = "";
  let timer: ReturnType<typeof setTimeout> | null = null;
  let ended = false;

  const clear = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const drain = () => {
    clear();
    if (buffer === "") return;
    const text = buffer;
    buffer = "";
    flush(text);
  };

  return {
    push(text) {
      if (ended || text === "") return;
      buffer += text;
      if (buffer.length >= chars) drain();
      else timer ??= setTimeout(drain, ms);
    },
    /** Stops the batcher and hands back what it still holds, unsent: the caller sends it with the last chunk. */
    end() {
      if (ended) return "";
      ended = true;
      clear();
      const rest = buffer;
      buffer = "";
      return rest;
    },
  };
}

/** The list under an answer: "[1] Title — URL" per article it cited. Empty when it cited none. */
export function sourcesBlock(sources: { n: number; title: string; url: string }[]): string {
  if (sources.length === 0) return "";
  return `\n\nSources\n${sources.map((s) => `[${s.n}] ${s.title} — ${s.url}`).join("\n")}`;
}
