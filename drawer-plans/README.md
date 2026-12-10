# Drawer plans

Plans for **Ask Titus**, the copilot drawer on every page, and for what grew out of it. Each plan is built one step at
a time ("implement drawer plan `<file>`"); this page says where each one stands. Last updated 2026-12-10.

| Plan | What it's for | Status |
|---|---|---|
| [1. Ask Titus becomes a small agent](%5BDONE%5D%201.%20ask-titus-agent.md) | A tool loop, answers from my Medium articles, the "How Ask Titus works" page | ✅ Done |
| [2. Ask Titus beyond text](%5BDONE%5D%202.%20ask-titus-beyond-text.md) | Cards in replies, the microphone, voice out (images not pursued) | ✅ Done |
| [3. My writing, inside your agent](%5BDONE%5D%203.%20my-writing-in-your-agent.md) | My articles as a private MCP server for other people's agents, with smoke tests and a Python client | ✅ Done |
| [4. Articles that update themselves](%5BDONE%5D%204.%20articles-that-update-themselves.md) | A daily GitHub Action drafts each new Medium post into a PR for me to review | ✅ Done |
| [5. Ask Titus, inside your agent](5.%20ask-titus-inside-your-agent.md) | The whole copilot as a private A2A agent: other people's agents ask it questions or send a JD for a fit brief | ⚪ Idea, not started |
| [6. Ghost Titus, a head-tracked hologram](6.%20ghost-titus-hologram.md) | A sci-fi Titus who seems to stand inside the screen: webcam head tracking moves the 3D view, and he speaks the drawer's replies | ⚪ Idea, parked |

---

## Plan 1: Ask Titus becomes a small agent · ✅ done

| Phase | What | Status |
|---|---|---|
| 1 | A hand-written tool loop in `/api/chat` (≤4 rounds, no agent framework); `show_on_page` moved onto it | ✅ Shipped |
| 2 | `search_writing`: answers from my Medium articles (via Jev), with `[n]` footnotes and a Sources row | ✅ Shipped |
| 3 | `/colophon`, "How Ask Titus works", with the eval scorecard | ✅ Shipped |

The acceptance checklists inside the plan were never ticked off; the work itself shipped.

---

## Plan 2: Ask Titus beyond text · ✅ done

| Step | What | Status |
|---|---|---|
| 1 | **Cards**: A2UI v1.0 evidence card and compare table; article questions filter the Writing page | ✅ Shipped (PR #21) |
| 2 | **More cards**, only as they earn a place | ⚪ Nothing planned. The tool element and staff-pass cards were dropped: they copied a page into the drawer |
| 3 | **Images** | ⛔ Not pursued (decided 2026-11-30, below) |
| 4 | **Microphone in**: speak a question, the words land in the box to check and send | ✅ Shipped (PR #22) |
| 5 | **Voice out**: it speaks back when you speak to it | ✅ Shipped (PRs #24, #30, #31) |

### Step 3: images, not pursued

Weighed and dropped on 2026-11-30. Ask Titus never generates images, and it takes none from visitors:

- **Architecture diagrams in** turn the drawer into a free consult, and people would take the copilot's word as mine.
- **Any image in** invites the selfie and "how do I look?". The drawer stays a targeted experience.
- **Job-description screenshots in** (for recruiter mode) were the one targeted idea. Not worth it: recruiters already
  have the JD as text, and pasting beats a screenshot on a laptop. It would add cost, privacy wording and evals.
- **My own article figures under answers** (one per reply at most, tap to enlarge) came closest. Too few images earn
  it: 49 of my 64 posts open with an AI-generated cover, and in a sample of the images inside posts only about 1 in 4
  or 5 was a real diagram or chart; the rest were UI screenshots that mean nothing out of context. Not worth a feature
  and a curation pass for a few dozen figures.

### Step 5: voice out, as built

The plan's version (a "Listen" button, my cloned voice via ElevenLabs, or no voice) was replaced on 2026-11-28:

- **If you speak your question, the reply is spoken back. If you type, it stays silent.** Only for that one question.
- The voice is **Kokoro** (`am_puck`), an open model that runs **in the visitor's browser** on WebGPU, in a Web
  Worker: free per reply. The patched model (172 MB, scripts in `scripts/kokoro/`) is on my Hugging Face and kept in
  the browser's cache, never in git.
- **Spoken replies are for computers only.** On phones and tablets questions can still be asked by voice, but replies
  are written out and the voice is never downloaded: long replies ran iPhone Safari out of memory and it reloaded the
  page (`bug-reports/[Done] 2026-11-29-iphone-safari-refreshes-during-voice-reply.md`). The drawer, the colophon and the
  tour's closing line say so ("on a laptop I'll answer out loud").
- Cards are never read out: a spoken reply says in one line that it put something on screen.
- Spec: `docs/superpowers/specs/2026-11-28-voice-reply-design.md`. Build plan:
  `docs/superpowers/plans/2026-11-28-voice-reply.md`.

The engineering story (the spike): Safari couldn't unpack Kokoro's pronunciation dictionary; the iPhone's silent
switch muted the audio; the older ONNX Runtime hung on the iPhone; the newer one filled the audio with NaN (an
averaging step overflowing half-precision numbers); a "bad phone line" crackle was fixed by running the voice
generator's last layers in full precision.

---

## Plan 3: my writing, inside your agent · ✅ done

Picked from a fresh round of ideas on 2026-11-30 (the rest are below, under "Ideas for the next round"). Opus wrote
the spec and plan, a separate Sonnet session built it, and Opus reviewed it before I merged.

| Part | What | Status |
|---|---|---|
| Server | `/api/mcp` with three read-only tools over my articles: `search_writing` (three at a time, a cursor for more), `read_article`, `browse_writing`. Same Jev search as Ask Titus; no chat, no OpenAI call | ✅ Shipped (PR #32) |
| Private by key | Every call needs a key from `MCP_API_KEYS`; no key, no access. Visitors use Ask Titus instead | ✅ Shipped (PR #32) |
| Where it's mentioned | Only the colophon section "My writing, inside your agent" (write to me for a key) and the MCP box on its diagram | ✅ Shipped (PR #32) |
| Smoke tests | `scripts/mcp-smoke-local.sh` and `scripts/mcp-smoke-remote.sh` | ✅ Shipped (PR #32) |
| Python client | `python/main.py` (FastMCP): lists tools, searches, pages, reads an article | ✅ Shipped (PRs #33, #34) |

Why private: it was designed public, but every search spends Jev credit shared with Ask Titus, and a script hammering
it could break Ask Titus's search. The full story, the safety limits and what's logged are in the plan file.

---

## Plan 4: articles that update themselves · ✅ done

The first idea from the 2026-11-30 list. A Sonnet session built it, and Opus reviewed it before I merged (PR #35,
2026-12-01).

- **What it does:** `.github/workflows/articles-sync.yml` runs every morning at 08:17 Singapore time. It reads my
  Medium feed, and if a post is new it drafts the summary, keywords, section notes and desk with `gpt-6-luna` (the
  same prompts as `npm run articles:build`). Then it opens a "New article: …" PR. Merging that PR is my review, and
  the post then shows up everywhere: Ask Titus, Writing, the article count, `/llms.txt` and the MCP server.
- **What happens when something goes wrong:**
  - **Tests or the build fail:** the PR opens as a draft.
  - **Any other error:** it opens an `articles-sync` issue, and the next good run closes it.
  - **The OpenAI budget runs out:** it opens one `articles-budget` issue and the run stays green.
  - **I close a PR without merging it:** the post is drafted again the next day.
- **Renamed posts:** feed posts are matched to the export by Medium post id, so a post my editor renames isn't added
  twice.
- **Cost and traces:** it has its own OpenAI key in a project capped at USD 2. One article costs about USD 0.001.
  Each article gets a LangSmith trace in `personal-website`.
- **Practice run:** Actions → "Articles sync" → Run workflow, with `pretend_new` set to an existing slug. This opens a
  "[Practice]" PR. The first one was green on 2026-12-01.

---

## Plan 5: Ask Titus, inside your agent · ⚪ idea, not started

Written down 2026-12-09, not for now. Plan 3 put my articles in other people's agents over MCP; this puts the whole
copilot there over A2A, with two skills: `ask` (a question about my work) and `fit_brief` (a JD in, a fit brief out).
Unlike the MCP server, every message spends my OpenAI tokens, so it's private by key from day one, with its own capped
OpenAI project and limits per key. Six questions to settle before building are in the plan file.

---

## Plan 6: Ghost Titus, a head-tracked hologram · ⚪ idea, parked

Written down 2026-12-10, not for now. A glowing Titus who looks like he's standing inside the visitor's screen: their
webcam tracks their head, and the 3D view moves to match (the Johnny Lee Wii trick, not a real hologram). He speaks the
drawer's replies in the Kokoro voice. It costs nothing per visit but touches the visitor's camera, so it's opt-in, and
frames never leave the browser. Step 0 comes first: try True3D's Window Mode and see whether people say "wah".

---

## Ideas for the next round

The rest of the 2026-11-30 list, not started. Each needs its own brainstorm first.

1. **Know who comes.** Vercel Web Analytics (no cookies, so the privacy line stays true): did that LinkedIn post send
   anyone?
2. **A field guide: "When I'd pick what."** LangGraph vs LlamaIndex vs CrewAI, LoRA vs RAFT vs GRPO: short verdicts,
   each linked to the article where I earned it. Drafted from my writing, published only after I approve it.
3. **Open-source Ask Titus as a starter kit.** The tool loop, evals, in-browser voice and A2UI cards as a template
   other engineers can fork, plus a Medium post on how it's built. Shipped "as is, no support".
4. **A public quality bar on the colophon.** Lighthouse, accessibility and load-time scores from a scheduled job,
   beside the eval scorecard. Never a number a script didn't produce.
5. **Open-source credits that update themselves.** My merged PRs pulled from GitHub on a schedule, one line each on
   what it fixed.

---

## Open questions

None left in these plans. Answered: cards only when they help, at most one per reply; the mic puts words in the box
rather than sending them; voice out is Kokoro (`am_puck`), spoken back only to spoken questions, on computers only;
no images.

## Also open, outside these plans

- **Teach agents that call the MCP server to handle broad questions (a prompt task).** On 2026-12-07 the eval ran
  three goal-shaped questions ("How would you design production-ready agents?" and two like it) through search word
  for word, and got the deployment and framework articles. Not Bouncer, LiteLLM, Agent Memory or the testing guide.
  Those four never say "production"; their summaries talk about routing, gateways, memory and testing. Ask Titus is
  fine (it picks from the library list in its prompt and read all four), and a good calling agent writes its own
  topics, but nothing tells it to. The fix is wording only, no search changes, in `app/api/mcp/route.ts`:
  - `SERVER_INSTRUCTIONS` (clients add it to the calling agent's system prompt): for a broad or goal-shaped
    question, don't search the question as written. Either break it into the concrete concerns behind it, up to three
    topics per call ("production-ready agents" becomes "guardrails and query routing", "agent memory",
    "testing agents"), or call `browse_writing` first and pick from the map.
  - The `search_writing` description and its `topics` field: the same rule in one line, with that example.
  - To check: a smoke test, or `python/main.py`, that asks a broad question through a real client (Claude) and
    confirms the four articles come back. Update the colophon's MCP section only if the tool wording it quotes changes.

- **The library tree fills up in about a year.** Ask Titus's index of every article (`renderWritingTree`) has a cap,
  `TREE_MAX_CHARS` (32,000). On 2026-12-01 it was 21,128 for 65 articles, about 325 per article: room for about 33
  more. Once it's full, the daily articles sync opens an issue instead of a PR. Decide then: raise the cap, or shorten
  the summaries.

- **The computer vision eval question** ("Have you worked on computer vision use cases?"): on the 26 Nov run the reply
  cited the right article but didn't name Illumina or SMU. The checker was loosened the next day ("SMU", "MITB" or
  "Singapore Management University" all count) but hasn't been rerun. To check:
  `npm run eval:writing -- --only "computer vision"` (needs my OpenAI key).
