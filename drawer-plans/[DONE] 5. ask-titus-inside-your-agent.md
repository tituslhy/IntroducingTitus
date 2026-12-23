# Plan 5: Ask Titus, inside your agent (an A2A service)

**Owner:** Titus · **Status:** built on branch `feat/a2a-agent`, not merged · **Date:** 2026-12-09
**Spec and plan:** `docs/superpowers/specs/2026-12-12-a2a-agent-design.md`, `docs/superpowers/plans/2026-12-12-a2a-agent.md`
**Builds on:** plan 1 (the tool loop), plan 3 (the private MCP server and its keys)
**To build it:** brainstorm the open questions below first, then a spec and a build plan, the way plan 3 was made
(Opus writes the spec and plan, a Sonnet session builds, Opus reviews before I merge).

## The idea

Plan 3 put my articles inside other people's agents over MCP. This plan puts **the whole copilot** there, over
**A2A** (Agent2Agent): someone's agent asks Ask Titus a question and gets my answer back, the way a visitor does in
the drawer.

Why A2A and not more MCP: MCP is for handing an agent data and tools, and the caller's model does the thinking. A2A is
for one agent talking to another agent that does its own thinking. Ask Titus is an agent with its own prompt, tools
and voice, so A2A is the protocol that fits. Plan 3 left "an A2A agent card" out of scope on purpose; this picks it up.
I write about MCP, A2A and ACP, and the site would then run two of them.

## What it would be

- **An A2A endpoint** in the same Next.js app and Vercel deploy, at `/api/a2a` (JSON-RPC binding).
- **An agent card** at `/.well-known/agent-card.json`: the agent's name, what it does, its skills, and that it needs
  a key. A2A expects this card to be public. It says how to call the agent; it doesn't let anyone in.
- **Two skills**, both reusing code that already runs the site:

| Skill | What the caller sends | What comes back | Reuses |
|---|---|---|---|
| `ask` | A question about my work, experience, projects or writing | My answer in my voice, with links to the articles it cites | The system prompt, `lib/copilot-loop.ts`, `search_writing` |
| `fit_brief` | A job description | A fit brief: where I match, where I don't, from my record | `app/api/fit` and `lib/fit-brief.ts` (recruiter mode) |

`fit_brief` may be the more useful of the two: a recruiter's sourcing agent could send a JD and get a brief back
without anyone opening the site.

### What doesn't carry over

- **`show_on_page`**: it drives the site (scrolls, opens passes). There's no page on the other end, so the A2A
  version of the loop leaves it out.
- **Voice**: in and out are both browser features. A2A replies are text.
- **Cards**: my cards are A2UI, which was made to travel over A2A, so a client that can draw A2UI could get them.
  First version: text only. Cards come later, if a real client can show them.

## The big difference from plan 3: it costs money per message

The MCP server never calls OpenAI. The caller's model does the thinking, and the site only pays for Jev searches.
Here **every message runs my copilot on my OpenAI key** (`gpt-6-luna`), plus Jev for any search. Today `/api/chat`
refuses calls that don't come from the site (an origin check), so nobody else can spend that. An A2A endpoint opens a
door around that check on purpose, which is why it must be locked from the first day:

- **Private by key, like plan 3.** `Authorization: Bearer <key>`, checked first, in constant time, before the body is
  read. Fails closed: no keys configured means every call is refused. Same refusal wording as the MCP server ("write
  to tituslhy@gmail.com for a key").
- **A hard spending cap.** Proposal: its own OpenAI key in its own project with a small monthly cap, the way the
  articles sync has one (USD 2). If someone's agent loops, the cap stops it, and Ask Titus on the site keeps working.
- **Limits per key**, not only per IP (an agent on a server has one IP): a few questions a minute and a daily
  ceiling, tighter for `fit_brief`, which costs several turns' worth.
- **The Vercel Firewall rule on `/api/`** (20 a minute per IP) covers it too.

## Things to decide before building

1. **Who is on the other end?** A recruiter's agent, another engineer's agent, or just a demo for people who read my
   A2A articles? The answer decides which skill comes first and how much effort the agent card's wording deserves.
2. **The same keys as the MCP server, or separate ones?** Separate (`A2A_API_KEYS`) means I can hand out MCP access
   (cheap) without handing out the copilot (costs per message). Proposal: separate, reusing `lib/mcp-auth.ts`.
3. **Conversation memory.** The drawer sends the whole conversation every time; the server stores nothing. A2A
   clients send one message at a time and expect the agent to remember the thread (its "context"). Options: answer
   each message on its own (simplest, no storage), or keep a short thread somewhere for an hour (needs a store such as
   Upstash Redis). Proposal: single questions first.
4. **Streaming.** A2A can stream a reply as it's written (over the same kind of stream the drawer uses). Proposal: the
   first version replies whole; add streaming if a real client wants it.
5. **Findable where?** Like the MCP server: only on the colophon (an "As an A2A agent" tab beside "As an MCP"?), plus
   the public agent card. No masthead line, no tour clause.
6. **SDK or by hand?** The official `@a2a-js/sdk` speaks the protocol; the tool loop stays hand-written either way.
   Check which A2A version is current when building (1.0 as of December 2026) and pin the package, as plan 3 pinned
   the MCP ones.

## Safety and logging

The same rules as the MCP server and `/api/chat`: never log a key, an IP or the text of a question or answer; one line
per call with the key's *name*, the skill, timing and token counts; a refused call logs only that it was refused.
LangSmith tracing follows whatever `/api/chat` does at the time.

## Testing it

- Unit tests for the key check, the agent card and both skills (the unit-test-writer agent).
- Smoke scripts like plan 3's: `scripts/a2a-smoke-local.sh` and `scripts/a2a-smoke-remote.sh`.
- A real client: a small Python script beside `python/main.py`, using the official `a2a-sdk`, that reads the card,
  asks a question and requests a fit brief.
- The scope rules hold over A2A: an off-topic or salary question gets the same polite redirect as in the drawer
  (add one or two to the eval).
