# Drawer plans

Plans for **Ask Titus**, the copilot drawer on every page. Each plan is built one step at a time ("implement drawer
plan `<file>`"); this page says where each one stands. Last updated 2026-11-30.

| Plan | What it's for | Status |
|---|---|---|
| [1. Ask Titus becomes a small agent](1.%20ask-titus-agent.md) | A tool loop, answers from my Medium articles, the "How Ask Titus works" page | ✅ Done |
| [2. Ask Titus beyond text](2.%20ask-titus-beyond-text.md) | Cards in replies, the microphone, voice out (images not pursued) | ✅ Done |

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

## Open questions

None left in these plans. Answered: cards only when they help, at most one per reply; the mic puts words in the box
rather than sending them; voice out is Kokoro (`am_puck`), spoken back only to spoken questions, on computers only;
no images.

## Also open, outside these plans

- **The computer vision eval question** ("Have you worked on computer vision use cases?"): on the 26 Nov run the reply
  cited the right article but didn't name Illumina or SMU. The checker was loosened the next day ("SMU", "MITB" or
  "Singapore Management University" all count) but hasn't been rerun. To check:
  `npm run eval:writing -- --only "computer vision"` (needs my OpenAI key).
