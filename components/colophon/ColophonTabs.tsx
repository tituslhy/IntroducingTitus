import Link from 'next/link'
import { A2A_PATH, COLOPHON_PATH, MCP_PATH } from '@/lib/content'

const TABS = [
  { key: 'how', href: COLOPHON_PATH, label: 'How it works' },
  { key: 'mcp', href: MCP_PATH, label: 'As an MCP' },
  { key: 'a2a', href: A2A_PATH, label: 'As an A2A agent' },
] as const

/**
 * The three-tab row at the top of the colophon pages: how Ask Titus works, the same search as an MCP server, and
 * the agent itself over A2A.
 * The current tab is a dark pill; the other a hairline one. Instant hover swap (no transition-colors), and it
 * wraps on a phone instead of scrolling sideways.
 */
export default function ColophonTabs({ current }: Readonly<{ current: 'how' | 'mcp' | 'a2a' }>) {
  return (
    <nav aria-label="Ask Titus pages" className="pt-[clamp(28px,4vw,56px)]">
      <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
        {TABS.map(({ key, href, label }) => (
          <li key={key}>
            <Link
              href={href}
              aria-current={key === current ? 'page' : undefined}
              className={`inline-block rounded-full px-4 py-2 font-mono text-[13px] ${
                key === current ? 'border border-ink bg-ink text-paper' : 'border border-rule text-ink-soft hover:border-ink hover:text-ink'
              }`}
            >
              {label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  )
}
