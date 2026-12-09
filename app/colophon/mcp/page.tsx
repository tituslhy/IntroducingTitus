import type { Metadata } from 'next'
import Link from 'next/link'
import Footer from '@/components/Footer'
import Reveal from '@/components/Reveal'
import ColophonTabs from '@/components/colophon/ColophonTabs'
import { McpDiagram } from '@/components/colophon/ReplyDiagram'
import { ARTICLE_COUNT_NUMBER, COLOPHON_PATH, MCP_PATH, MCP_URL, numberToWords } from '@/lib/content'
import { EMAIL } from '@/lib/profile'
import { PAGE_SIZE } from '@/lib/search-config'

const TITLE = 'Ask Titus as an MCP | Titus Lim'
const DESCRIPTION =
  'Plug my articles into your own agent: a private, read-only MCP server over Streamable HTTP. Write to me for a key.'

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: MCP_PATH },
  openGraph: { title: TITLE, description: DESCRIPTION, url: MCP_PATH },
  twitter: { title: TITLE, description: DESCRIPTION },
}

const KEY_MAILTO = `mailto:${EMAIL}?subject=MCP%20key`

/** The tools, exactly as app/api/mcp/route.ts registers them: the arguments are the route's own. */
const TOOLS: [name: string, args: string, what: string][] = [
  [
    'search_writing',
    'topics (up to 3) · cursor',
    `Finds my articles on up to three topics, ${numberToWords(PAGE_SIZE)} at a time. Pass the cursor for the next ${numberToWords(PAGE_SIZE)}: it never searches again.`,
  ],
  ['read_article', 'id · section', 'Reads one article in full, or just one section of it.'],
  ['browse_writing', 'no arguments', 'Lists my whole library by theme, in one call.'],
]

// The snippets are built from MCP_URL, so the endpoint lives in one place. YOUR_KEY is the only key placeholder.
const CLAUDE_CODE = `claude mcp add --transport http titus-writing \\
  ${MCP_URL} \\
  --header "Authorization: Bearer YOUR_KEY"`

const CURSOR = `{
  "mcpServers": {
    "titus-writing": {
      "url": "${MCP_URL}",
      "headers": { "Authorization": "Bearer YOUR_KEY" }
    }
  }
}`

const PYTHON = `import asyncio, json
from fastmcp import Client
from fastmcp.client.transports import StreamableHttpTransport

URL = "${MCP_URL}"
transport = StreamableHttpTransport(URL, auth="YOUR_KEY")  # sent as "Bearer YOUR_KEY"

async def main():
    async with Client(transport) as client:
        found = await client.call_tool("search_writing", {"topics": ["agent memory"]})
        page = json.loads(found.content[0].text)
        for a in page["articles"]:
            print(a["id"], a["title"])

        if page.get("cursor"):  # the next 3: the cursor only, no new search
            more = await client.call_tool("search_writing", {"cursor": page["cursor"]})
            print([a["title"] for a in json.loads(more.content[0].text)["articles"]])

asyncio.run(main())`

const SNIPPETS: [label: string, code: string][] = [
  ['Claude Code', CLAUDE_CODE],
  ['Cursor · .cursor/mcp.json', CURSOR],
  ['Python · FastMCP', PYTHON],
]

const prose = 'text-[18px] leading-[1.65] text-ink [text-wrap:pretty]'
const label = 'font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-ink-soft'
const keyLink = 'rounded-full bg-paper px-5 py-2.5 font-mono text-[13px] font-medium text-ink hover:bg-amber-hi'

/** One section in the colophon's item layout: folio and title pinned on the left, the content on the right. */
function Section({ folio, title, children }: Readonly<{ folio: string; title: string; children: React.ReactNode }>) {
  return (
    <Reveal>
      <section
        aria-labelledby={`mcp-${folio}`}
        className="mt-[clamp(32px,4.5vw,56px)] grid grid-cols-1 gap-y-5 border-t border-rule pt-[clamp(28px,4vw,44px)] min-[900px]:grid-cols-[minmax(0,300px)_minmax(0,1fr)] min-[900px]:gap-x-12"
      >
        <h2 id={`mcp-${folio}`} className="m-0 flex flex-col gap-2">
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

export default function McpPage() {
  return (
    <main className="text-ink">
      <div className="mx-auto max-w-[1280px] px-[clamp(18px,4vw,56px)]">
        <article className="pb-[clamp(32px,5vw,64px)]">
          <ColophonTabs current="mcp" />

          <header className="pt-[clamp(20px,3vw,36px)]">
            <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.2em] text-amber">Colophon</p>
            <h1 className="mt-3 font-serif text-[clamp(44px,4.6vw,64px)] font-medium leading-[1.02] tracking-[-0.025em] [text-wrap:balance]">
              My writing, inside your <em className="italic text-amber">agent</em>
            </h1>
            <p className="mt-4 max-w-[60ch] font-serif text-[clamp(18px,1.7vw,20px)] italic leading-[1.5] text-ink-soft [text-wrap:pretty]">
              Ask Titus answers on this site. This is the other way in: the same search over my articles, as an MCP server
              your own agent can call. It serves my Medium articles and nothing else, it&rsquo;s read-only, it never chats,
              and it needs a key.
            </p>
          </header>

          {/* The server: a dark tile like the headline tiles, but its figure is the address */}
          <Reveal>
            <div className="glow-tile mt-[clamp(24px,3vw,36px)] flex flex-col gap-5 rounded-[28px] bg-ink px-[clamp(22px,3vw,40px)] py-[clamp(24px,3vw,36px)] text-paper">
              <span className="font-mono text-[11px] font-medium uppercase tracking-[0.16em] text-[oklch(0.88_0.02_78)]">
                The server
              </span>
              <code className="break-all font-mono text-[clamp(18px,2.4vw,30px)] font-medium leading-[1.25] text-amber-hi">
                {MCP_URL}
              </code>
              <p className="m-0 font-mono text-[13px] leading-[1.6] text-[oklch(0.88_0.02_78)]">
                Streamable HTTP · send <code>Authorization: Bearer &lt;your key&gt;</code> · without one it answers 401
              </p>
              <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
                <a href={KEY_MAILTO} className={keyLink}>
                  Write to me for a key →
                </a>
                <span className="font-mono text-[12px] text-[oklch(0.88_0.02_78)]">A key per person, named, so I can switch one off.</span>
              </div>
            </div>
          </Reveal>

          <Section folio="01" title="How a search runs">
            <McpDiagram articleCount={ARTICLE_COUNT_NUMBER} />
            <p className={`${prose} mt-5`}>
              Jev ranks every article and the server hands them over {numberToWords(PAGE_SIZE)} at a time. Your model asks for
              more and does the thinking, on your tokens; I pay only for the searches. Reading an article or browsing the
              library comes straight from the corpus, with no search at all.
            </p>
          </Section>

          <Section folio="02" title="The tools">
            <ul className="m-0 grid list-none grid-cols-1 gap-4 p-0 min-[900px]:grid-cols-3">
              {TOOLS.map(([name, args, what]) => (
                <li key={name} className="rounded-[20px] bg-paper-deep px-5 py-5">
                  <code className="font-mono text-[14px] font-medium text-amber">{name}</code>
                  <p className="mt-1 font-mono text-[12px] text-ink-soft">{args}</p>
                  <p className="mt-3 text-[15px] leading-snug text-ink">{what}</p>
                </li>
              ))}
            </ul>
          </Section>

          <Section folio="03" title="Connect your agent">
            <div className="flex flex-col gap-4">
              {SNIPPETS.map(([name, code]) => (
                <div key={name} className="min-w-0 rounded-[28px] bg-latte px-[clamp(18px,2.4vw,28px)] py-5">
                  <p className={`${label} mb-3`}>{name}</p>
                  <pre className="m-0 overflow-x-auto whitespace-pre font-mono text-[13px] leading-[1.6] text-ink">{code}</pre>
                </div>
              ))}
            </div>
          </Section>

          <Section folio="04" title="Limits and privacy">
            <div className="grid grid-cols-1 gap-4 min-[900px]:grid-cols-2">
              <div className="rounded-[20px] bg-paper-deep px-5 py-5">
                <h3 className={`${label} m-0`}>Limits</h3>
                <p className="mt-3 text-[15px] leading-snug text-ink">
                  10 new searches a minute and 300 a day. Following a cursor, reading and browsing share the site&rsquo;s
                  limit of 20 requests a minute.
                </p>
              </div>
              <div className="rounded-[20px] bg-paper-deep px-5 py-5">
                <h3 className={`${label} m-0`}>Privacy</h3>
                <p className="mt-3 text-[15px] leading-snug text-ink">
                  I log which key called, with timing and counts. Never your search terms, the articles you read, or your
                  address.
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
