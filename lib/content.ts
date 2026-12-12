/**
 * Canonical shared content values.
 *
 * These figures are quoted in more than one place across the site (page
 * copy, metadata, and — soon — the copilot system prompt). This file is
 * the source of truth for each value; update it here once,
 * so every consumer picks up the change from a single spot instead of
 * drifting out of sync the way "Ten years" / "8+ years" / "Fifty two" did.
 */

import articleThemes from '@/content/article-themes.json'
import articlesMeta from '@/content/articles-meta.json'

/** When I started building production AI: April 2018, at the Energy Market Authority (ROLES in lib/profile.ts). */
export const CAREER_START = { year: 2018, month: 4 } as const

/** Whole years from `start` to `now`, in Singapore time: a year is added on the 1st of the start month. */
export function yearsSince(start: { year: number; month: number }, now: Date = new Date()): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Singapore', year: 'numeric', month: 'numeric' }).formatToParts(now)
  const year = Number(parts.find((p) => p.type === 'year')?.value)
  const month = Number(parts.find((p) => p.type === 'month')?.value)
  return year - start.year - (month < start.month ? 1 : 0)
}

/**
 * Whole years of professional experience (the front page says "Eight years"), counted from CAREER_START so it
 * never needs editing: 8 until March 2027, then 9. Worked out when the server loads this module; pages are
 * re-rendered at most daily (`revalidate` in app/layout.tsx), so the site picks up the new year without a deploy.
 */
export const YEARS_EXPERIENCE_NUMBER = yearsSince(CAREER_START)

/** Years of professional experience, as used in taglines and metadata. */
export const YEARS_EXPERIENCE = `${YEARS_EXPERIENCE_NUMBER}+ years`

/**
 * Canonical article count. Written by scripts/build-articles.ts from the
 * Medium export, so it tracks the corpus the copilot searches. (The meta file
 * holds only the count: this module is imported by client components, and
 * the article bodies must never reach the browser.)
 */
export const ARTICLE_COUNT_NUMBER: number = articlesMeta.count

const ONES = [
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen',
]
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']

/** Editorial word form, unhyphenated to match the page copy: 65 → "sixty five". Supports 0–999. */
export function numberToWords(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n > 999) throw new RangeError(`numberToWords: unsupported ${n}`)
  if (n < 20) return ONES[n]
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? ` ${ONES[n % 10]}` : '')
  const rest = n % 100
  return `${ONES[Math.floor(n / 100)]} hundred${rest ? ` and ${numberToWords(rest)}` : ''}`
}

/**
 * Of the canonical article count, how many are on blockchain topics: the articles filed under the
 * Blockchain desk (their first theme in content/article-themes.json), so a new article moves it by itself.
 */
export const BLOCKCHAIN_ARTICLE_COUNT: number = Object.values(articleThemes.assignments as Record<string, string[]>).filter(
  (ids) => ids[0] === 'blockchain',
).length

/** Short numeral form, e.g. for taglines/metadata: "65 technical articles". */
export const ARTICLE_COUNT_SHORT = `${ARTICLE_COUNT_NUMBER} technical articles`

/** Longer prose form used in detailed bios. */
export const ARTICLE_COUNT_PROSE = `${ARTICLE_COUNT_NUMBER}+ published technical articles`

/** Word form for editorial copy (e.g. "Seven articles, of sixty five."). */
export const ARTICLE_COUNT_WORD = numberToWords(ARTICLE_COUNT_NUMBER)

/** Public Mastercard Agent Suite announcement. */
export const AGENT_SUITE_URL =
  'https://www.mastercard.com/global/en/news-and-trends/press/2026/january/mastercard-launches-agent-suite-to-ready-enterprises-for-a-new-e.html'

/** fictional-bassoon test coverage (the approved figure: "90%+ test coverage"). */
export const FICTIONAL_BASSOON_COVERAGE = '90%+'

/** Illumina anticipated savings, in millions of USD (the approved figure). */
export const ILLUMINA_SAVINGS_MILLIONS = 9

/** Prose form: "USD 9 million" — no dollar sign, matches the approved wording exactly. */
export const ILLUMINA_SAVINGS_PROSE = `USD ${ILLUMINA_SAVINGS_MILLIONS} million`

/** Compact figure-panel form: "$9M". */
export const ILLUMINA_SAVINGS_FIGURE = `$${ILLUMINA_SAVINGS_MILLIONS}M`

/** The page explaining how Ask Titus works (linked from the drawer, the footer, and nav item 05). */
export const COLOPHON_PATH = '/colophon'

/** Canonical production domain, used across metadata, sitemap, robots, and OG/icon routes. */
export const SITE_URL = 'https://introducing-titus.vercel.app'

/** The MCP server's page: how to connect your own agent (linked from the colophon's tabs, its diagram and #mcp). */
export const MCP_PATH = '/colophon/mcp'
/** The private MCP server's endpoint. Public on MCP_PATH by Titus's decision (2026-12-09); every call still needs a key. */
export const MCP_URL = `${SITE_URL}/api/mcp`

/** The A2A agent's page: how to call Ask Titus from your own agent (third tab on the colophon). */
export const A2A_PATH = '/colophon/a2a'
/** The private A2A endpoint (JSON-RPC). Public on A2A_PATH; every call still needs a key. */
export const A2A_URL = `${SITE_URL}/api/a2a`
/** The agent card: public by design, it says how to call the agent and lets no one in. */
export const A2A_CARD_URL = `${SITE_URL}/.well-known/agent-card.json`
