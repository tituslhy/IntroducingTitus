import type { Metadata } from 'next'
import Link from 'next/link'
import Footer from '@/components/Footer'
import Reveal from '@/components/Reveal'
import ColophonTabs from '@/components/colophon/ColophonTabs'
import { A2A_CARD_URL, A2A_PATH, A2A_URL, COLOPHON_PATH, SITE_URL } from '@/lib/content'
import { EMAIL } from '@/lib/profile'

const TITLE = 'Ask Titus as an A2A agent | Titus Lim'
const DESCRIPTION =
  'Call the agent behind Ask Titus from your own agent over A2A: two skills, a public agent card, and a key from me.'

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: A2A_PATH },
  openGraph: { title: TITLE, description: DESCRIPTION, url: A2A_PATH },
  twitter: { title: TITLE, description: DESCRIPTION },
}

const KEY_MAILTO = `mailto:${EMAIL}?subject=A2A%20key`

/** The skills, as the agent card lists them: the ids are the card's own. */
const SKILLS: [id: string, how: string, what: string][] = [
  [
    'ask',
    'send a plain text message',
    'A question about my work, experience, projects or writing. I answer in my own voice, searching and reading my articles as I go, and the answer streams back with the articles it used.',
  ],
  [
    'fit_brief',
    'send a data part: { "jobDescription": … }',
    'A job description, checked against my record. You get a verdict and one line per requirement, each marked strong, partial or not on file, with links to the pages that back it.',
  ],
]

// Built from SITE_URL, so the address lives in one place. YOUR_KEY is the only key placeholder.
const PYTHON = `import asyncio
import httpx
from a2a.client import A2ACardResolver, ClientConfig, ClientFactory
from a2a.helpers import get_artifact_text, new_text_message
from a2a.types import Role, SendMessageRequest

async def main():
    headers = {"Authorization": "Bearer YOUR_KEY"}
    async with httpx.AsyncClient(headers=headers, timeout=120) as http:
        resolver = A2ACardResolver(http, "${SITE_URL}")
        card = await resolver.get_agent_card()
        client = ClientFactory(ClientConfig(httpx_client=http)).create(card)

        question = new_text_message("What did you build at Illumina?", role=Role.ROLE_USER)
        async for event in client.send_message(SendMessageRequest(message=question)):
            if event.HasField("artifact_update"):
                print(get_artifact_text(event.artifact_update.artifact, delimiter=""), end="")

asyncio.run(main())`

const prose = 'text-[18px] leading-[1.65] text-ink [text-wrap:pretty]'
const label = 'font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-ink-soft'
const keyLink = 'rounded-full bg-paper px-5 py-2.5 font-mono text-[13px] font-medium text-ink hover:bg-amber-hi'

/** One section in the colophon's item layout: folio and title pinned on the left, the content on the right. */
function Section({ folio, title, children }: Readonly<{ folio: string; title: string; children: React.ReactNode }>) {
  return (
    <Reveal>
      <section
        aria-labelledby={`a2a-${folio}`}
        className="mt-[clamp(32px,4.5vw,56px)] grid grid-cols-1 gap-y-5 border-t border-rule pt-[clamp(28px,4vw,44px)] min-[900px]:grid-cols-[minmax(0,300px)_minmax(0,1fr)] min-[900px]:gap-x-12"
      >
        <h2 id={`a2a-${folio}`} className="m-0 flex flex-col gap-2">
          <span className="font-mono text-[11px] font-semibold tracking-[0.16em] text-amber">{folio}</span>
          <span className="font-serif text-[clamp(26px,2.6vw,34px)] font-medium leading-[1.08] tracking-[-0.02em] text-ink [text-wrap:balance]">
            {title}
          </span>
        </h2>
        <div className="min-w-0 [&>p]:max-w-[75ch]">{children}</div>
      </section>
    </Reveal>
  )
}

export default function A2aPage() {
  return (
    <main className="text-ink">
      <div className="mx-auto max-w-[1280px] px-[clamp(18px,4vw,56px)]">
        <article className="pb-[clamp(32px,5vw,64px)]">
          <ColophonTabs current="a2a" />

          <header className="pt-[clamp(20px,3vw,36px)]">
            <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.2em] text-amber">Colophon</p>
            <h1 className="mt-3 font-serif text-[clamp(44px,4.6vw,64px)] font-medium leading-[1.02] tracking-[-0.025em] [text-wrap:balance]">
              My agent, for your <em className="italic text-amber">agent</em>
            </h1>
            <p className="mt-4 max-w-[60ch] font-serif text-[clamp(18px,1.7vw,20px)] italic leading-[1.5] text-ink-soft [text-wrap:pretty]">
              Ask Titus answers on this site. This is the other way in: the same agent, called by yours over A2A. It
              answers questions about my work and checks a job description against my record, it remembers nothing
              between messages, and it needs a key.
            </p>
          </header>

          {/* The agent: a dark tile like the headline tiles, but its figure is the address */}
          <Reveal>
            <div className="glow-tile mt-[clamp(24px,3vw,36px)] flex flex-col gap-5 rounded-[28px] bg-ink px-[clamp(22px,3vw,40px)] py-[clamp(24px,3vw,36px)] text-paper">
              <span className="font-mono text-[11px] font-medium uppercase tracking-[0.16em] text-[oklch(0.88_0.02_78)]">
                The agent
              </span>
              <code className="break-all font-mono text-[clamp(18px,2.4vw,30px)] font-medium leading-[1.25] text-amber-hi">
                {A2A_URL}
              </code>
              <p className="m-0 font-mono text-[13px] leading-[1.6] text-[oklch(0.88_0.02_78)]">
                JSON-RPC over HTTP · A2A 1.0 · send <code>Authorization: Bearer &lt;your key&gt;</code> · without one it
                answers 401
              </p>
              <div className="flex flex-col gap-1">
                <span className="font-mono text-[11px] font-medium uppercase tracking-[0.16em] text-[oklch(0.88_0.02_78)]">
                  The agent card, public
                </span>
                <code className="break-all font-mono text-[clamp(13px,1.4vw,16px)] leading-[1.4] text-amber-hi">
                  {A2A_CARD_URL}
                </code>
              </div>
              <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
                <a href={KEY_MAILTO} className={keyLink}>
                  Write to me for a key →
                </a>
                <span className="font-mono text-[12px] text-[oklch(0.88_0.02_78)]">A key per person, named, so I can switch one off.</span>
              </div>
            </div>
          </Reveal>

          <Section folio="01" title="MCP or A2A">
            <p className={prose}>
              The MCP server hands your model my articles and nothing else: the thinking, and the answer, are your
              agent&rsquo;s. A2A is the other way round. You send my agent a message, it does its own thinking with my
              record in hand, and it replies in my voice. It&rsquo;s the same agent that answers in the drawer on this site,
              with a narrower toolbox: it can search and read my writing, and nothing else.
            </p>
          </Section>

          <Section folio="02" title="The two skills">
            <ul className="m-0 grid list-none grid-cols-1 gap-4 p-0 min-[900px]:grid-cols-2">
              {SKILLS.map(([id, how, what]) => (
                <li key={id} className="rounded-[20px] bg-paper-deep px-5 py-5">
                  <code className="font-mono text-[14px] font-medium text-amber">{id}</code>
                  <p className="mt-1 font-mono text-[12px] text-ink-soft">{how}</p>
                  <p className="mt-3 text-[15px] leading-snug text-ink">{what}</p>
                </li>
              ))}
            </ul>
            <p className={`${prose} mt-5`}>
              Send a job description as a data part, never as plain text: a plain message is a question, and questions are
              traced so I can improve the answers. A job description can be confidential, so it takes the fit_brief route,
              which is never traced. It must be between 80 and 8,000 characters.
            </p>
          </Section>

          <Section folio="03" title="Connect your agent">
            <div className="min-w-0 rounded-[28px] bg-latte px-[clamp(18px,2.4vw,28px)] py-5">
              <p className={`${label} mb-3`}>Python · a2a-sdk</p>
              <pre className="m-0 overflow-x-auto whitespace-pre font-mono text-[13px] leading-[1.6] text-ink">{PYTHON}</pre>
            </div>
            <p className={`${prose} mt-5`}>
              Any A2A 1.0 client works: read the card, then send messages to the address on it. The SDK adds the{' '}
              <code>A2A-Version</code> header itself.
            </p>
          </Section>

          <Section folio="04" title="Limits and privacy">
            <div className="grid grid-cols-1 gap-4 min-[900px]:grid-cols-2">
              <div className="rounded-[20px] bg-paper-deep px-5 py-5">
                <h3 className={`${label} m-0`}>Limits</h3>
                <p className="mt-3 text-[15px] leading-snug text-ink">
                  Each key gets 10 questions a minute and 20 a day, and 5 job descriptions every ten minutes and 30 a day.
                  Past a limit the agent answers with an error that says how long to wait, and spends nothing.
                </p>
              </div>
              <div className="rounded-[20px] bg-paper-deep px-5 py-5">
                <h3 className={`${label} m-0`}>Privacy</h3>
                <p className="mt-3 text-[15px] leading-snug text-ink">
                  OpenAI writes the replies and keeps the ones to questions; questions are traced in full to help me improve
                  them. Job descriptions are never traced. I log which key called, with timing and counts, never what was
                  said or your address. I remember no conversation between messages. A finished task is kept in server
                  memory so a client can fetch the result for ten minutes. After that it can’t be fetched, and it is
                  cleared, at the latest when a paused server wakes or shuts down. Fetching it later can miss if it lands
                  on another server.
                </p>
              </div>
            </div>
          </Section>

          <div className="mt-[clamp(32px,4.5vw,56px)] flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-rule pt-[clamp(20px,3vw,32px)]">
            <a
              href={KEY_MAILTO}
              className="rounded-full bg-ink px-5 py-2.5 font-mono text-[13px] font-medium text-paper hover:bg-amber hover:text-ink"
            >
              Write to me for a key →
            </a>
            <Link href={COLOPHON_PATH} className="font-mono text-[13px] text-ink-soft underline underline-offset-2 hover:text-ink">
              ← How Ask Titus works
            </Link>
          </div>
        </article>
      </div>
      <Footer />
    </main>
  )
}
