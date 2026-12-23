# Ask Titus as an A2A agent — design

**Date:** 2026-12-12 · **Owner:** Titus · **Status:** approved 2026-12-12
**Builds on:** drawer plan 5 (`drawer-plans/[DONE] 5. ask-titus-inside-your-agent.md`), the tool loop (`lib/copilot-loop.ts`),
recruiter mode (`app/api/fit`), the private MCP server (`app/api/mcp`, spec `2026-11-30-mcp-writing-server-design.md`).

## Why

Plan 3 put my articles inside other people's agents over MCP: their model does the thinking, my server hands over
data. This puts **the whole copilot** behind A2A: another agent sends Ask Titus a message, and my agent does its own
thinking (its prompt, its tools, its voice) and replies. The site then runs both protocols, which is the story.

**Who it's for:** mainly me. It exists to be written about in a Medium article ("the same site, two protocols") and
demoed from a real client. Strangers using it is not the goal; I may hand a key to a few people later.

**What success looks like:** a reader of the article can see, on the wire, what A2A gives that MCP doesn't: an agent
card that describes skills, a task that moves through states, live progress while the agent works, and an answer
delivered as an artifact. The build is by the book (A2A 1.0, the official SDK, pinned), so a reader can reproduce it.

## Goals

- An A2A 1.0 agent at `/api/a2a` (JSON-RPC binding) with two skills, `ask` and `fit_brief`, and **streaming**:
  tool steps arrive as status updates while the agent works.
- A public agent card at `/.well-known/agent-card.json`.
- Private by key, with a hard spending cap, from the first deploy.
- Same voice and scope rules as the drawer: an off-topic or salary question gets the same redirect.
- A Python client using the official `a2a-sdk`, beside `python/main.py`, that the article can show.
- A colophon tab, "As an A2A agent", the way "As an MCP" is done.

## Non-goals

- **Memory across messages.** Each message is answered on its own; `contextId` is accepted and echoed but no history
  is kept. (Option 3 in the brainstorm; a later step if the article needs a follow-up demo. It would need a store and
  new privacy wording.)
- Push notifications, `tasks/resubscribe`, multi-tenant task listing.
- The REST and gRPC bindings; A2A 0.3 legacy compatibility.
- A2UI cards over A2A, voice, `show_on_page`. Replies are text (and the fit brief's JSON).
- Writing the Medium article itself.

## Anti-goals (failure even if it technically works)

- An endpoint anyone can use to spend my OpenAI money, or that can drain the Jev credit Ask Titus on the site depends on.
- A key, an IP, a job description or question text in a log line. A job description sent to `fit_brief` in a trace.
- One key holder able to read another's questions, job descriptions or answers.
- Answers that drift from the drawer's voice or scope, or that talk about a page the caller can't see
  ("I've scrolled you to…").
- A card that claims something the server doesn't do (memory, push, resubscribe).

## Approaches considered

| | Approach | Trade-off | Verdict |
|---|---|---|---|
| A | **Official `@a2a-js/sdk` inside a Next.js route.** Its framework-free `JsonRpcTransportHandler` + `DefaultRequestHandler`; we write only the `AgentExecutor` | One pinned dependency; spec-correct (version checks, card and message shapes); "built on the official SDK" is the honest article story. Tasks live in the SDK's in-memory store, per instance | **Picked** |
| B | Protocol by hand: JSON-RPC methods over the existing loop | No dependency, every line visible; easy to drift from the spec in ways a real client catches; more to test; a homemade protocol is a weaker article | Rejected |
| — | A separate Python service | Rewrites the copilot loop in a second language | Dropped early |

Streaming level (decided in the brainstorm): **option 2**, streaming with live progress, no memory. Option 1 (whole
replies only) looked like a plain API in a different envelope; option 3 (memory) needs a store.

## Decided

### Endpoint and card

- `app/api/a2a/route.ts`: POST only, JSON-RPC binding, A2A 1.0 method names (checked in the pinned SDK,
  `dist/server/index.js`): **`SendMessage`** (returns the finished task), **`SendStreamingMessage`** (SSE),
  **`GetTask`**, **`CancelTask`**. Every other method (`ListTasks`, `SubscribeToTask`, push-config methods,
  `GetExtendedAgentCard`) answers JSON-RPC `-32601` before reaching the SDK. (The 0.3 names `message/send`,
  `tasks/get` … are not accepted.)
- `@a2a-js/sdk` pinned to exactly **1.3.0** (latest on 2026-12-12, A2A protocol 1.0), as `mcp-handler` is. Its only
  runtime dependency is `jose`; no Zod, so no clash with `zod@3.25.76`/`zod4`. Node ≥20 (repo has 22), ESM and CJS.
- **The route does what the SDK's Express adapter does, since `JsonRpcTransportHandler` doesn't** (the adapter's code
  in `dist/server/express/index.js` is the reference):
  - read the `A2A-Version` header into the `ServerCallContext` and call `validateVersion(version, card, "JSONRPC")`.
    A request without the header counts as 0.3 and is refused with `-32009`; the Python SDK sends `1.0` itself, and
    the smoke scripts must send `A2A-Version: 1.0`.
  - SSE framing as the adapter: `data: <json>\n\n` per event, `event: error` for an error mid-stream, a plain JSON-RPC
    reply for an error before the first event.
  - set the context's `User` to the key's *name*, so tasks are scoped per key (otherwise every key shares the
    `"unknown"` scope).
  - reject `returnImmediately: true` on `SendMessage` (the executor would outlive the response on Vercel).
- **One `DefaultRequestHandler` and task store per function instance**, built once with a fixed card (production
  URL). A handler per request would get a fresh store and `GetTask` would never find anything.

**What it looks like on the wire (A2A 1.0, for the article):** task states are `"TASK_STATE_SUBMITTED"`,
`"TASK_STATE_WORKING"`, `"TASK_STATE_COMPLETED"`, `"TASK_STATE_FAILED"`, `"TASK_STATE_CANCELED"`; parts are
`{"text": …}` and `{"data": …}` (no `kind` field); stream events are `{"task": …}`, `{"statusUpdate": …}`,
`{"artifactUpdate": …}`, `{"message": …}`, with no `final` flag. The executor's first event is a `Task` in the
submitted state.
- Agent card at `/.well-known/agent-card.json` (an app route), public, no key needed. A2A expects the card to be
  readable; it says how to call the agent, it doesn't let anyone in. It declares:
  - name "Ask Titus", a description in my voice that says it is private and answers each message on its own
  - the `/api/a2a` interface, protocol 1.0, JSON-RPC
  - a Bearer security scheme, required
  - capabilities: `streaming: true`, `pushNotifications: false`
  - the two skills below, with examples
- The card's name and description come from `lib/profile.ts` like the system prompt, so they follow a role change.
  The **public card route** rewrites the endpoint URL to the request's own origin, so on a Vercel preview the card
  points at that preview and the Python client and `a2a-smoke-remote.sh` can test it end to end. *(My call.)* The
  handler's internal card keeps the fixed URL. Serve it through the SDK's `AgentCard.toJSON` (plain
  `JSON.stringify` leaks a `$case` field into the security scheme).

### Who may call

- **Its own keys:** env `A2A_API_KEYS`, the same `name=key` format and rules as `MCP_API_KEYS` (names
  `[a-z0-9_-]{1,40}`, keys ≥32 chars, malformed entries ignored). Separate so MCP access (cheap) can be given without
  the copilot (costs per message). Reuse `lib/mcp-auth.ts`'s logic by generalising it over the env name and wording;
  **the MCP server's behaviour and tests stay unchanged**.
- Checked **first**, in constant time, before the body is read, for every method. Fails closed. Refusal: 401,
  `{"error":"This A2A agent is private. Write to tituslhy@gmail.com for a key."}`,
  `WWW-Authenticate: Bearer realm="titus-agent"`. No OAuth.
- **Its own OpenAI key and capped project:** env `A2A_OPENAI_API_KEY`, in its own OpenAI project with a USD 2 monthly
  cap (the articles sync's pattern; turn on "Enforce a hard limit" under the project's Limits, or the budget only
  alerts). **No fallback** to `OPENAI_API_KEY`: unset means the agent answers 503 after the
  key check. If my client loops, the cap stops it and Ask Titus on the site keeps working.
- **Limits per key** (an agent on a server has one IP), in-app like the other routes: `ask` 10 a minute and 20 a day;
  `fit_brief` 5 per 10 minutes and 30 a day. Only `SendMessage`/`SendStreamingMessage` are limited; the route
  pre-parses the body to learn the skill before handing it to the SDK. Over the limit: a JSON-RPC error with a
  server-defined code outside the A2A range (-32001 to -32009), saying when to retry, no model call. Like every
  limiter here (`lib/api-guards.ts`), the counts are per function instance, so the daily figures are soft. Accepted.
- **Jev credit** (`TYPESAFE_API_KEY`, shared with Ask Titus on the site). One `ask` can make up to 3 `search_writing`
  calls of up to 3 topics (each two Jev stages) plus up to 3 `read_writing` calls and 10 section picks
  (`lib/search-config.ts`): about 50 Jev calls in the worst case, a handful normally. So, on top of the per-key
  limits, **an A2A-wide budget of 300 searches and section picks a day** (per instance, counted through the tools'
  search and pick hooks; one search is up to two Jev stages, so a worst-case `ask` spends about 20 units). When it's spent, `ask` runs without the reading tools and its channel rules make it say it couldn't search
  my writing just now. *(My call: protects the site's search without a second Jev key.)*
- Bodies over 40 KB get 413 (a job description is at most 8,000 chars). The Vercel Firewall rule on `/api/` covers it too.

### Choosing the skill

A2A has no standard "call this skill" field, so the message's shape decides:

- A message with a **data part** `{ "jobDescription": "<text>" }` → `fit_brief`.
- Otherwise its **text parts**, joined → `ask`.
- The card's skill descriptions and examples say exactly this, so a client (and a reader) knows how to ask for a brief.
- A JD pasted as plain text goes to `ask`, which answers in prose, and, like any `ask` message, is traced in full.
  The card's `ask` description and the colophon say so: send a job description as `fit_brief`, never as plain text.

### `ask`

- Runs `copilotStream` (same model, same ≤4 rounds, same 45 s timeout and 6,000-char output cap as `/api/chat`) with
  the system prompt, a per-request context message (today's date, no prior citations), and a new **A2A channel
  rules** system message, like `SPOKEN_REPLY_RULES`: you're answering another agent, not a visitor on the site; there
  is no page and no cards; give full links (`https://introducing-titus.vercel.app/...`) where the drawer would move the
  page; same voice, same scope rules, same `[n]` citations.
- Tools offered: `search_writing` and `read_writing` only, filtered by name from `createCopilotTools` (which always
  returns all four). No `show_on_page`, no `show_card`. The drawer prompt states its `show_on_page` rules as orders
  (`prompts/copilot-system-prompt.md` ~113, 159–166), so **render an A2A variant of the template** without the
  page-and-card sections, rather than overriding them with a later message. The drawer's rendered prompt stays
  byte-for-byte the same (a test pins it).
- Over the stream, in order:
  1. a `Task` in `TASK_STATE_SUBMITTED` (first event, as the SDK requires), then `TASK_STATE_WORKING`
  2. each tool step as a working status update whose message is the step's label ("Searching my writing for …",
     then its done label). Reasoning headlines (`thought`) may be sent the same way; builder's call.
  3. one artifact, `answer`, **streamed as it's written** (decided 2026-12-12). The SDK *adds a part* per `append`
     rather than joining text, so deltas are **batched** (about 200 characters or 250 ms, whichever first): the first
     update `append: false`, the rest `append: true`. The last chunk (`lastChunk: true`) carries a "Sources" list
     (`[n] Title — URL`) built from the `source` events. At the 6,000-char cap the stream stops with that last chunk.
     The Python client joins parts with no separator (`delimiter=""`).
  4. completed. On an upstream failure or timeout: failed, with a short generic message (no internals). Text
     already sent stays sent (a half answer marked failed), as in the drawer. Retry once, as `/api/chat` does, only
     if **nothing at all has been emitted yet** (no step updates, no text) and the error isn't an OpenAI API error.
- **Stopping spend when the caller leaves:** the SDK starts the executor without waiting for it, so a dropped stream
  does not stop the model loop by itself. The route creates an `AbortController`, aborts it when the response stream
  is cancelled (and on `CancelTask`), and passes its signal to the executor (via the request context); the executor
  hands it to `copilotStream`. `CancelTask` works only if it lands on the same instance, so the card and colophon
  don't advertise it. *(My call.)*
- **Traced** in LangSmith as `/api/chat` is at the time (full text), marked as the A2A channel with the key's name.
  `ChatTrace.start` (`lib/copilot-tracing.ts:46`) takes no tags today, so it gains an optional metadata/tags
  argument; the drawer's traces are unchanged. OpenAI `store` setting as `/api/chat` (it relies on stored responses
  for `previous_response_id` chaining), so the colophon says OpenAI keeps `ask` replies, as the drawer's line does.

### `fit_brief`

- The same structured call as `/api/fit` (shared code, not a copy): `copilot-fit-prompt.md`, the JSON schema,
  `sanitizeFitBrief`, `store: false`, 45 s. JD length rules: 80 to 8,000 chars, else a clear error.
- Streams `submitted` → `working` ("Reading the job description against my record") → two artifacts:
  `fit_brief` as a **data part** (the sanitised brief, with each page target turned into a full URL on the site) and
  `fit_brief_text` as a short markdown rendering of it → `completed`.
- **Never traced.** Job descriptions can be confidential.

### Tasks on Vercel

The task store lives in one function instance. Streaming happens inside one request, so the main path always works;
a later `GetTask` may land on another instance and get "task not found". Accepted and said in the colophon.

The SDK's `InMemoryTaskStore` keeps every task whole (the question, a JD, the answer) for as long as the instance
lives, readable by `GetTask`. That contradicts "nothing is remembered", so the route uses a **small wrapper store**:
tasks are scoped per key (above), dropped **10 minutes** after they finish, and capped in number (oldest out first).
For `fit_brief` the stored task keeps no message history (the JD), only status and artifacts. Memory only, never
written anywhere. The colophon's privacy line says so ("kept in server memory for ten minutes so a client can fetch
the result, then dropped").

### Logging

We never log a presented token, a key, an IP, question text, a JD, answer text or task ids. One line per call:
`{ event: "a2a_call", skill, client, ms, status, rounds?, toolCalls?, outputChars?, limited? }`, `client` being the
key's *name*. A refused call logs exactly `{"event":"a2a_auth_refused"}`. The SDK itself logs task and message ids
(random UUIDs, no content) on some errors (`console.warn/error` in `dist/server/index.js`); accepted as they carry no
personal data, noted in a comment.

### Where it's findable

- The agent card (public by design) and a new colophon tab **"As an A2A agent"** at `/colophon/a2a`, beside
  "How it works" and "As an MCP" (`ColophonTabs` gets a third tab; nav 06 stays underlined on all three).
- `/colophon/a2a` mirrors `/colophon/mcp`'s layout: what it is (one paragraph on A2A vs MCP), the endpoint and card
  URLs, the two skills and how to ask for each, a Python example (the client below), limits, privacy (`ask`
  messages are traced in full, so send a JD as `fit_brief`, which is never traced; OpenAI writes the replies and keeps
  `ask` replies; a finished task is held in server memory for ten minutes, then dropped; no conversation is
  remembered between messages), and "write to me for a key".
- The colophon's `#mcp` section gains one sentence and a link to the new tab.
- No masthead line, no tour clause, no `/llms.txt` mention.

### Testing

- Unit tests (unit-test-writer agent): the key check and refusal, the card (served shape, origin rewrite), method
  allow-list, version check, per-key task scope, skill routing, the executor's event sequence for both skills (mocked
  model), batching, limits and the Jev budget, abort on disconnect, the task store's expiry, no-fallback 503, the
  drawer prompt unchanged, log lines carrying nothing private. The MCP auth tests pass unchanged.
- Smoke scripts like plan 3's: `scripts/a2a-smoke-local.sh`, `scripts/a2a-smoke-remote.sh` (card, 401 without a key,
  one streamed `ask`, one `fit_brief`), sending `A2A-Version: 1.0`.
- `python/a2a_client.py` with the official Python `a2a-sdk` pinned to **1.4.1** (latest, protocol 1.0, Python ≥3.10)
  in `python/pyproject.toml`: reads the card, streams an `ask` and prints each status update and the answer as it
  arrives, then requests a fit brief. This is the article's demo.
- Scope holds over A2A: an off-topic and a salary question each get the drawer's redirect (in the smoke script, and in
  the eval if it can call the A2A path cheaply).

### Docs to update

`CLAUDE.md` (a short A2A section beside the MCP one), `drawer-plans/5. …` (status) and `drawer-plans/README.md`.

## Left to the builder

- The exact SDK wiring inside the route, following the Express adapter as described above.
- How `lib/mcp-auth.ts` is generalised (a shared keyring module or a factory), as long as MCP is unchanged.
- Whether reasoning headlines go out as status updates.
- How the A2A template variant is rendered (a marked section the renderer drops, or a second template), as long as
  the drawer's prompt is unchanged.
- The wrapper task store's cap on count.

(The repo runs Next 16, not 14 as CLAUDE.md's stack line says; build against what's installed.)

## Before deploying (Titus)

1. Create an OpenAI project "ask-titus-a2a" with a USD 2 monthly cap ("Enforce a hard limit" on, under Limits, or it only alerts) and a key; set `A2A_OPENAI_API_KEY`.
2. Make a key (`openssl rand -hex 32`); set `A2A_API_KEYS=titus-python=<key>`.
3. Both in `.env.local` and in Vercel (Production and Preview).
