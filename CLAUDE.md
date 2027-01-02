# CLAUDE.md — Personal Website (tituslhy)

## Ralph Wiggum Protocol (READ THIS FIRST)
Before writing ANY code:
1. Read `CLAUDE.md` completely, and `lib/profile.ts` for career facts (the single source of roles, projects and copy)
2. Confirm your understanding of what is being asked
3. Ask clarifying questions if anything is ambiguous
4. Only then write code

Do not skip step 1. Do not assume. Read the project first.

---

## Who This Is For
You are building the personal website of **Lim Hsien Yong (Titus)** — Lead AI Engineer (sign-off = the top role's exact title, `SIGN_OFF_TITLE` in `lib/profile.ts`).
Primary audience: hiring managers, technical leads, C-suite sponsors, GenAI/ML community.
This site is a professional brand presence and web-form resume. Not a blog. Not a diary.

---

## Sub-Agent Routing Rules
- ALL test writing, test generation, and coverage improvement tasks → unit-test-writer agent
- After any new component, API route, or utility function is written → unit-test-writer agent
- Never handle test work in the main thread directly
- Skip for pure Tailwind/styling-only changes

---

## Issue Agent (GitHub Actions)
One Haiku 5.5 agent, opt-in and owner-only: label **your own** issue (`.github/workflows/issue-agent.yml`; ≤50 turns for bugs, ≤15 per feature run; 20-min agent step inside a 25-min job).
- `agent:bug` → triages, attempts the smallest fix (up to ~12 files) with regression tests, runs lint/test/build, re-reads its diff, opens a PR (`Fixes #N`; draft if not green). Too big → triage comment and stops. Behaviour: `.github/issue-agent/bug.md`.
- `agent:feature` → one question per run until you reply `approved` to its scope summary, then posts a **to-do comment** on the issue and labels it `agent:ready`. No repo changes. Implement locally with `implement issue #N` (needs `gh`: `brew install gh && gh auth login`). Behaviour: `.github/issue-agent/feature.md`.
- Status labels `agent:waiting-on-titus`, `agent:pr-open`, `agent:ready`; `agent:off` stops it on that issue. A merged/closed bug PR ends the bug track; re-add the label with a new comment to restart. If a run errors or hits its turn limit, it comments with the run link. It runs on my Claude subscription (the allowance my own sessions use): out of it, the comment says so with the reset time; close to it, a heads-up comment (`.github/shared/claude-usage.sh`, shared with the articles check).
- Every outward action goes through validated scripts in `.github/issue-agent/` (`thread.sh` drops non-owner comments; `comment.sh`, `label.sh`, `push.sh`, `pr.sh` act only on this issue and its `agent/issue-N-*` branch). Runner permissions: `managed-settings.{bug,feature}.json`, installed as Claude Code managed policy (overrides `.claude/settings.json`). The scripts and policy shape the agent's normal path; they don't contain an agent that goes rogue while running tests it wrote, so **branch protection on `main` is required**. On the runner the agent writes its own regression tests (cost); locally the unit-test-writer rule above still applies. Tests: `__tests__/issue-agent-{workflow,scripts}.test.ts`.

One-time setup:
```bash
claude setup-token                      # copy the token, then:
gh secret set CLAUDE_CODE_OAUTH_TOKEN
for l in agent:bug agent:feature agent:waiting-on-titus agent:pr-open agent:ready agent:off; do gh label create "$l" --force; done
```
Plus Settings → Actions → General → "Allow GitHub Actions to create and approve pull requests", and **branch protection on `main`** (Settings → Rules → require a PR before merging).

---

## Tech Stack
- **Framework:** Next.js 14 (App Router)
- **Styling:** Tailwind CSS
- **Components:** shadcn/ui where needed
- **Deployment:** Vercel (migrated from GitHub Pages)
- **Static assets:** `/public/` directory

Remove static export config. Vercel supports full Next.js — no `output: 'export'` needed:
```js
// next.config.js
const nextConfig = {
  images: { unoptimized: true },
  basePath: '',
}
```

API routes are now supported. Use `/app/api/` for server-side logic.

Do not deviate from this stack unless explicitly instructed.

---

## Design Rules (Non-Negotiable)

> **Source of truth:** `design_handoff_personal_site/README.md` (Editorial Redesign).
> It supersedes any conflicting visual rule below. Decisions ratified from that
> handoff are reflected inline.

### Visual
- **Light (warm cream paper) by default.** Dark mode is an optional toggle, OFF by
  default — skip building the toggle for now unless asked.
- **Accent color: aged amber** `oklch(0.62 0.155 55)` (≈ `#b76a23`). Replaces the
  old `#F59E0B` everywhere — `#F59E0B` is too bright on cream.
- **Second accent: indigo** `oklch(0.34 0.10 254)` — reserved for the Illumina
  project on Projects only. Everything else, including Illumina's Experience tile, stays
  on amber; latte (`--latte*`) is a neutral tone, not an accent.
- **Font pairing: Newsreader** (headings/name — variable serif) + **IBM Plex Mono**
  (body/code/tags). DM Serif Display is dropped.
- **Aesthetic:** Editorial serif type on cream paper, brought to life with soft rounded
  tiles (adopted 2026-11-21; mock: `design/rethink/site-style.html`). Inner pages share
  one grammar, built from `components/tiles/`:
  - **Item layout:** name pinned on the left (300px column), content on the right.
  - **Results row:** dark tiles at the top of a page; clicking one scrolls to and rings its source.
  - **Dark tile** (`HeroTile`, `.glow-tile`): the one headline per item, figure huge in
    amber-hi over a slow amber glow; figures fade and rise into place on first view (`RiseIn`; never a count-up, which shows false numbers mid-count).
  - **Cream tiles** (`bg-paper-deep`, radius 20): the details. **Latte boxes** (`bg-latte`,
    radius 28): anything nested under something bigger, or earlier.
  - **Small capital mono labels** (`GroupLabel`) head each group; tools are rounded pills.
  - **Ask pill** (`AskPill`) closes an item: "Ask about X →" opens Ask Titus with its question.
  - Hover lifts tiles 3px; all motion respects reduced motion. No shadows on type.
  - A button whose hover swaps dark and light (background and text both flip) swaps instantly: no `transition-colors`.
    A fade passes through a grey where the text matches its background and the button seems to flash.
  - **Same same but different:** each page keeps this grammar but may add its own flair. Writing is a
    newspaper (*The Titus Times*, mock `design/rethink/writing-paper.html`): editions by year, one desk per theme.
    Experience is a desk of **staff passes** (mock `design/rethink/experience-passes.html`), one per role in its
    company's colour and logo; picking one up shows that role right under the desk, one at a time (when Ask Titus names several roles, it picks up all their passes and shows those roles together, until the visitor picks one again), and "Show all roles" lists every one. Projects is a cinema
    (mock `design/rethink/projects-reel.html`): each project has a **projector** (`components/projects/Projector`) that plays
    its opening artwork, its title card, then its other frames by itself while on screen (pauses on hover, keyboard focus, a frame pick or Pause; starts paused for
    reduced motion); fictional-bassoon also plays its architecture diagram; Illumina, built at work, plays two diagrams instead of screenshots; earlier work shares one projector;
    open source is the closing credits; a sticky programme row jumps between sections. Education keeps
    the plain tile grammar. About is a **periodic table** of every tool I've used (`components/about/PeriodicTable`,
    data in `lib/about.ts`, spec `docs/superpowers/specs/2026-11-22-about-periodic-table-design.md`): it plays chapter by
    chapter (a chapter row jumps between them): logos light up in the order I picked them up, an amber ring marks what I used every day at that point,
    and the dark tile in the table's notch carries the date, story line and photos.
- **Layout:** A short front page plus six routes (`/experience`, `/education`, `/projects`, `/writing`,
  `/about`, `/colophon`), with a sticky nav. Desktop-first. Fully responsive.
  Front page design: `docs/superpowers/specs/2026-11-21-front-page-redesign-design.md`.
- **Headshot:** Profile photo in masthead. File: `/public/headshot.jpeg` —
  rectangular 3:4, 1px ink border, `object-position: 50% 30%`, subtle saturate/
  contrast filter. No circle crop, no amber ring/glow.
- **Other photos of me:** only the chapter photos on About (`public/about/`: Toyota keychain, MITB poster,
  Illumina nameplate, UOB team selfie, SMU pillar, Dev Week hackathon win, SFF booth demo), in the periodic table's dark tile. Candid moments of the work, never holiday or lifestyle shots.
- **No stock photos. No illustrations, except the four pieces of opening artwork on Projects, each the first frame on its project's projector, before the title card: the fictional-bassoon bear (`public/projects/bassoon-bear.mp4`, a 5-second silent loop made with Qwen, poster `bassoon-bear-poster.webp`) and three stills made with OpenAI image generation (`public/projects/stills/`: `introducing-titus.webp`, `illumina-rag.webp`, `margin-call.webp`). Credits in `public/projects/CREDITS.md`. Don't add more without asking me. Tech logos only in the front-page hero animation and the About periodic table**
  (files in `public/logos/` and `public/logos/table/`, credits in `public/logos/CREDITS.md`, never a tool I haven't used —
  e.g. no TypeScript: I'm Python- and SQL-heavy, with basic JavaScript).
  **Employer logos** appear only on the Experience staff passes (`public/logos/companies/`), small and unaltered.
  Elsewhere, typography, headshot, and hairline structure carry the weight.

### What This Site Is NOT
- NOT a purple gradient SaaS template
- NOT a generic portfolio with skill bars (meaningless)
- NOT Inter/Roboto/Space Grotesk (banned)
- NOT a glowing dark-terminal portfolio (superseded — the site is cream editorial now)

---

## Site Structure

### Navigation (sticky top nav, page links)
`T·L` | `01 Experience` | `02 Education` | `03 Projects` | `04 Writing` | `05 About` | `06 Ask Titus` (→ `/colophon`) + `Get in touch` CTA
- The current page's item is underlined in amber; nav is opaque, hides on scroll-down,
  reappears on scroll-up. Pages live in `SITE_PAGES` (`lib/profile.ts`).
- Brand "T·L" at left goes to the front page. Mobile: two rows, all links visible.

### Page 1 — Home
**Hero / Masthead:**
- Headshot: `/public/headshot.jpeg` — rectangular 3:4, 1px ink border, no ring/glow
- Name: Lim Hsien Yong (Titus)
- Tagline: "I build AI systems — from architecture to the boardroom."
- Sub-tagline: *8+ years building production AI. 50 technical articles. Solo from zero to production.*
- CTAs: `View Experience` | `Read Writing` | `GitHub` | `LinkedIn` | `Medium`
- Resume: "Resume available on request" — subtle text link/badge only, NOT a primary CTA

**Tech Stack Section ("What I Work With"):**
Grouped tag grid (NO skill bars):
- AI/GenAI Frameworks: LangChain, LangGraph, LlamaIndex, CrewAI, Autogen, DSPy, MCP, A2A
- Languages: Python (Expert), SQL (Expert), Java (Proficient)
- Infrastructure: Docker, Kubernetes/Helm, GitHub Actions, Jenkins, vLLM
- Databases: PostgreSQL, Oracle DB, Redis, MongoDB, Qdrant, Neo4j
- Observability: Grafana, Prometheus, Loki, Langfuse, Arize Phoenix, ELK
- Cloud: AWS, GCP, Azure, Snowflake

**Passions ("What Drives Me"):**
3–4 punchy cards:
- Building production AI systems that actually work under real constraints
- Writing technical content that explains complex systems to humans
- Open-source contributions to the frameworks I use
- Closing the gap between AI research and engineering reality

**Social links:**
- GitHub: https://github.com/tituslhy
- LinkedIn: https://www.linkedin.com/in/titus-lim-hsien-yong/
- Medium: https://medium.com/@tituslhy
- Email: tituslhy@gmail.com

---

### Page 2 — Experience
Reverse chronological timeline/card layout. Each card:
- Company | Role | Dates | Location
- 3-line architecture-level summary (no client-sensitive specifics)
- Tech stack as inline tags
- Optional: key metric/achievement callout

*(See `lib/profile.ts` for full role content)*

---

### Satellite page — `/colophon` ("How Ask Titus works")
One satellite page, linked from the drawer ("How this works"), the footer, and the main nav (last item, "Ask Titus").
The production note for the copilot: same editorial system, ~68ch reading column. Its `#mcp` section ("My writing, inside your agent") is two sentences and a link to the sub-page **`/colophon/mcp` ("Ask Titus as an MCP")**. Both pages open with a two-tab row (`ColophonTabs`: How it works · As an MCP), and nav 06 stays underlined on both. Its "How it's tested"
scorecard reads `content/eval-results.json` (written only by `npm run eval:writing`) and is hidden when that
file is missing. Never show a number a script didn't produce; never publish the system prompt verbatim.

---

### Copilot Bubble (Floating, All Pages)
An editorial "Ask Titus" FAB fixed to the bottom-right of every page (ink pill →
drawer that opens upward). Visual shell follows the README; backend is unchanged.

**Behaviour:**
- Click FAB → drawer opens upward (translateY/scale, ~220ms)
- Drawer has a close button; header reads "Ask **Titus**"
- Empty state shows 3 starter prompts
- Typing indicator (3 amber dots) while awaiting response, captioned with what is really happening: a plain waiting word (Thinking, Reasoning… changing every 3s) until the model's reasoning-summary headline arrives (bold title only, never the paragraph), then one line per tool step ("Searching my writing for …"). Steps fold into one line above the reply ("Searched my writing · read 3 articles"), opening to list them
- Session-only memory (useState, no persistence)
- Voice reply: a question asked through the mic gets its reply shown and spoken; typed questions stay silent. Kokoro-82M (`am_puck`) runs in the visitor's browser on WebGPU, in a Web Worker (`lib/voice-reply/`); no WebGPU, no voice. The patched model is on Titus's Hugging Face (`KOKORO_MODEL`, 172 MB, kept in the browser's cache), never in git. The drawer's privacy line is short: where replies can be spoken it is "OpenAI writes the replies (logged to improve them) and transcribes voice clips (I don’t keep them)." (sticky for the visit, as the voice may be cached); elsewhere it ends "Nothing is stored in your browser." The colophon carries the model host and cache. **Spoken replies are for computers only** (laptops and desktops). On any phone or tablet (`isHandheld`: an iPhone/iPad, or a coarse primary pointer) questions can still be asked by voice but replies are written out, the voice is never downloaded (one cached before is deleted, `clearVoiceCache`) and the privacy line keeps "Nothing is stored in your browser": on an iPhone long replies ran Safari out of memory and it reloaded the page (bug-reports/[Done] 2026-11-29-iphone-safari-refreshes-during-voice-reply.md), and other phones are untested. There the empty drawer says "Want to hear me speak? Ask me out loud on a laptop." and a spoken question's reply ends with the same nudge. The colophon and the tour's closing line ("on a laptop I’ll answer out loud") say so too. The "Can’t hear anything? Turn off silent mode." strip is dormant until iOS speaks again. The worker makes long sentences in pieces of ≤160 characters (`splitForVoice`). Never set `storageBufferCacheMode: "lazyRelease"`: it made the iPhone die on the first sentence, even "Hello". As a safety net, a tab-only sessionStorage mark (`lib/voice-reply/crash-guard.ts`) is set while speaking; if a page starts with it still there, the voice stays off for that visit and replies are written out.
- Markdown rendered via `react-markdown`, restyled editorial (serif, amber `<a>`)
- Mobile responsive

**API Route:**
- `/app/api/chat/route.ts` — server-side proxy to OpenAI
- Reads `OPENAI_API_KEY` from environment (Vercel dashboard)
- Never expose key to browser

**OpenAI Integration:**
- Model: `gpt-6-luna`
- Tools (hand-written loop in `lib/copilot-loop.ts`, ≤4 rounds, no agent framework):
  `show_on_page` and `search_writing` (my Medium articles via Jev, cited as `[n]`).
  No web search. Corpus: `npm run articles:build` from `resources/medium-export.zip` (the full refresh); new posts arrive daily as a PR from `articles-sync.yml`, and merging it approves the drafted notes. Claude Sonnet 5.5 fact-checks those notes against the article, corrects the wrong ones on the PR's branch and comments with what it changed, before and after (`articles-check.yml`, called by the sync; behaviour `.github/articles-check/check.md`; told to read only the article and its notes, no shell, edits, web or GitHub access, answers in structured output with a corrected note per problem). Claude never writes files: after it finishes, `apply.mjs` writes only corrections it can verify (the quoted words are in that note, plain one-line text), the article tests run, and a commit is pushed to the branch, never main; if the tests fail nothing is pushed and the corrections stay suggestions. It fixes what's wrong, not wording. It never blocks the PR; out of Claude allowance it comments "Checker skipped" and the job fails so "Re-run failed jobs" checks later. Run it by hand from Actions with a branch, PR, slugs and model (sonnet/opus). A Vercel schedule (`vercel.json`, `app/api/articles-sync`, private: no public URL) starts that workflow at 08:17 SGT through GitHub's API (`GITHUB_DISPATCH_TOKEN`, Production only); GitHub's own cron stays as the backup.
- System prompt: see `prompts/copilot-system-prompt.md`
- Medium profile URL passed as context: https://medium.com/@tituslhy

**Voice:** First-person ("I built…", not "Titus built…"). Dry, precise, lightly
warm. No emoji, no exclamation points. Two short paragraphs max unless asked, except questions about a specific school, programme, project or role: those get the story behind the headline, two to four short paragraphs.

**Scope Rules (enforced via system prompt):**
- Answer ONLY questions about Titus's work, experience, projects, skills, writing
- If answer unknown: "I don't have that on file — feel free to write to me directly at tituslhy@gmail.com"
- Never fabricate experience or skills not in context
- Redirect off-topic questions politely back to my work
- Redirect salary/availability/personal questions to email

**Copilot system prompt file:** `prompts/copilot-system-prompt.md` (a template; its `{{TOKENS}}` are filled from `lib/profile.ts`). The fit brief lives beside it in `prompts/copilot-fit-prompt.md`.

### MCP Server (`/api/mcp`)
My Medium articles over MCP, **private: every call needs an API key** (spec `docs/superpowers/specs/2026-11-30-mcp-writing-server-design.md`, amended 2026-11-30). Titus hands keys to people who ask; the URL is published on `/colophon/mcp` (decided 2026-12-09). Without a key, every request gets 401.
- **Route:** `app/api/mcp/route.ts`, built with `mcp-handler` 2.x + `@modelcontextprotocol/server` 2.x (both pinned). Streamable HTTP, **stateless** (a handler per request, no sessions); GET and DELETE answer 405 (with a key). Tool schemas use the aliased `zod4` (the app's own `zod` stays 3.25.76: the MCP packages need a Zod with JSON Schema output).
- **Keys (`lib/mcp-auth.ts`):** env `MCP_API_KEYS`, a comma-separated list of `name=key` pairs (`titus-python=<hex>,alex=<hex>`; make a key with `openssl rand -hex 32`). Names are `[a-z0-9_-]{1,40}`, keys at least 32 characters; a malformed entry is ignored, never a crash. Callers send `Authorization: Bearer <key>`, compared in constant time (sha256 + `timingSafeEqual`, every key checked). **Fails closed:** unset, or no valid entry, refuses every request. The check runs first in `serve()`, before the body is read, for every method (an unkeyed GET is 401, not 405). Refusal: 401, `{"error":"This MCP server is private. Write to tituslhy@gmail.com for a key."}`, `WWW-Authenticate: Bearer realm="titus-writing"`. No OAuth, no resource metadata, and not mcp-handler's `withMcpAuth` (it would invite clients into a sign-in flow we don't have). Add the variable in `.env.local` and in Vercel (Production and Preview); the env is read per request, so a redeploy picks up changes.
- **Three read-only tools, articles only:** `search_writing` (up to 3 topics, three articles at a time, a `cursor` for the rest), `read_article` (full text, or one section by key), `browse_writing` (themes with their articles). Logic in `lib/mcp-writing.ts`, cursor in `lib/mcp-cursor.ts`. Search is Ask Titus's (`searchMyWriting` + `mergeByTopic`, now in `lib/writing-merge.ts`); following a cursor never calls Jev. No chat, no OpenAI call, nothing but articles.
- **Limits:** only new searches are limited in the app, 10 a minute and 300 a day per IP (they spend Jev credit, which Ask Titus shares). Everything else is covered by the Vercel Firewall rule on `/api/` (20 requests a minute per IP, shared with every API route). Bodies over 16 KB get 413. No `checkOrigin`, no CORS: MCP clients are servers and desktop apps.
- **Never log** a presented token or a key, topics, cursors, requested ids, article text or IPs. One line per tool call: `{ event: "mcp_tool", tool, client, ms, results, remaining?, fallback?, limited? }`, where `client` is the key's *name*. A refused call logs exactly `{"event":"mcp_auth_refused"}`. Handler telemetry, `verboseLogs` and `onEvent` stay off for the same reason.
- **Findable (by design, only here):** `/colophon/mcp` (the real URL, the tools, setup for Claude Code, Cursor and Python, limits and privacy, and `McpDiagram`), reached from the colophon's `#mcp` section, the pointer under the reply diagram, and the tab row. No masthead line, no tour clause, no `/llms.txt` mention.

### A2A Agent (`/api/a2a`)
Ask Titus as an agent another agent can call, over A2A 1.0 (JSON-RPC, SSE streaming). **Private: every call needs a key** (spec `docs/superpowers/specs/2026-12-12-a2a-agent-design.md`, plan `docs/superpowers/plans/2026-12-12-a2a-agent.md`, drawer plan 5). Titus hands keys to people who ask; the URL and the public agent card are published on `/colophon/a2a`.
- **Route:** `app/api/a2a/route.ts`, on the official `@a2a-js/sdk` (pinned **exactly**, 1.3.0): its `DefaultRequestHandler` and `JsonRpcTransportHandler` do the protocol; the route adds what the SDK's Express adapter does (the `A2A-Version` check, SSE framing, the user on the call context) and the guards below. One handler and one task store per function instance. Methods: `SendMessage`, `SendStreamingMessage`, `GetTask`, `CancelTask`; anything else is -32601. `SendMessage` with `returnImmediately` is refused (-32602). A request with no `A2A-Version` counts as 0.3 and gets -32009. GET and DELETE answer 405 (with a key). `maxDuration` 120.
- **Keys (`lib/a2a-auth.ts`, on `lib/api-keys.ts`, which `lib/mcp-auth.ts` now shares):** env `A2A_API_KEYS`, the same `name=key` format and rules as `MCP_API_KEYS`, **separate** so MCP access (cheap) can be given without the agent (costs per message). Checked first, in constant time, before the body is read, for every method; fails closed. Refusal: 401, `{"error":"This A2A agent is private. Write to tituslhy@gmail.com for a key."}`, `WWW-Authenticate: Bearer realm="titus-agent"`. No OAuth.
- **Its own OpenAI key:** `A2A_OPENAI_API_KEY`, in its own OpenAI project with a USD 2 monthly cap. **Never falls back to `OPENAI_API_KEY`**: unset means 503 `{"error":"unavailable"}` after the key check, and Ask Titus on the site keeps working. Add it in `.env.local` and in Vercel (Production and Preview), with `A2A_API_KEYS`.
- **Two skills** (the card, `lib/a2a-card.ts`, served at `/.well-known/agent-card.json` through a rewrite to `/api/a2a/card`, public, its URLs taken from the request): `ask` (text, answered by `copilotStream` with `search_writing` and `read_writing` only: no `show_on_page`, no cards; prompt `buildA2APrompt` strips the `<!-- drawer-only -->` spans, the drawer's rendered prompt is byte-for-byte unchanged) and `fit_brief` (a data part `{ jobDescription }`, 80 to 8,000 characters, through `lib/fit-run.ts`, shared with `/api/fit`; artifacts `fit_brief` and `fit_brief_text`). Routing and the batching of streamed text are in `lib/a2a-message.ts`, the run in `lib/a2a-executor.ts` (45 s per attempt, one retry only if nothing was sent, a caller who leaves aborts the run).
- **Limits (`lib/a2a-limits.ts`), per key, in the app:** `ask` 10 a minute and 20 a day; `fit_brief` 5 per 10 minutes and 30 a day; only the two send methods are limited. Over: HTTP 200 with a JSON-RPC error `-32029`, `rate_limited`, `data.retryAfterSeconds`, no model call. Per function instance, so the daily figures are soft. Plus an A2A-wide **Jev budget** of 300 searches and section picks a day (a search is up to two Jev stages): when spent, `ask` runs without the reading tools and says it couldn't search just now. Bodies over 40 KB get 413. The route fails closed: a send it can't classify gets -32602.
- **Tasks (`lib/a2a-task-store.ts`):** memory only, scoped per key, dropped ten minutes after they finish, capped at 200 (oldest out), and a `fit_brief` task keeps no message history (the job description). `GetTask` may miss on another instance; the colophon says so.
- **Tracing:** `ask` is traced in full (LangSmith, name `a2a-ask`, `channel: "a2a"`), so the colophon tells callers to send job descriptions as `fit_brief`, which is **never traced**.
- **Never log** a token or key, an IP, question text, job description, answer text or task id. One line per call: `{ event: "a2a_call", skill, client, ms, status, rounds?, toolCalls?, outputChars?, limited? }`, `client` being the key's *name*. A refused call logs exactly `{"event":"a2a_auth_refused"}`. (The SDK itself logs random task and message ids, no content, on some errors: accepted.)
- **Findable (by design, only here):** the agent card, and `/colophon/a2a` ("Ask Titus as an A2A agent", third tab of `ColophonTabs`, nav 06 stays underlined), reached from the colophon's `#mcp` section and the tab row. No masthead line, no tour clause, no `/llms.txt` mention. Smoke tests: `scripts/a2a-smoke-local.sh`, `scripts/a2a-smoke-remote.sh`; a Python client that checks every step in `python/a2a/main.py` (official `a2a-sdk` 1.4.1; the MCP one is `python/mcp/main.py`).

### Visit counts (Vercel Web Analytics)
`components/VisitCounter.tsx` (`@vercel/analytics`), mounted last in `app/layout.tsx`. Read the figures in Vercel → Analytics.
- **Production host only:** previews and localhost are never counted. The host comes in as a prop: importing `lib/content` there would ship the article data to the browser.
- **Query strings and hashes are stripped** before anything is sent.
- **My own visits:** `?count=off` keeps that browser out of the figures (a localStorage mark), `?count=on` lets it back in.
- **An ordinary visit stores nothing in the browser.** The drawer's "Nothing is stored in your browser." and the "Track you" line on the colophon depend on it: no `identify()` or `group()` (Vercel's script writes those to localStorage) and no custom events.

---

## Content Rules
- **Tone:** Direct. Confident. Slightly warm. No corporate fluff. No buzzwords unless accurate.
- **No family details.** Ever.
- **No resume PDF hosted publicly.** All pages say: "Resume available on request" → mailto:tituslhy@gmail.com
- **No client-sensitive project specifics** in experience summaries.

---

## SEO & Meta
- Title: `Titus Lim | Lead AI Engineer` (from `SITE_TITLE` in `lib/profile.ts`, follows the top role)
- Description: `Lead AI Engineer with 8+ years building production AI systems. 65 technical articles. Open source contributor.` (`SITE_DESCRIPTION`, role and count derived)
- OG image: Warm cream editorial card with name + tagline (generate as static asset)
- Canonical URL: https://introducing-titus.vercel.app/

---
