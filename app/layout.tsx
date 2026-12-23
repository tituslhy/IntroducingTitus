import type { Metadata } from 'next'
import localFont from 'next/font/local'
import './globals.css'
import CopilotBubble from '@/components/CopilotBubble'
import Navigation from '@/components/Navigation'
import VisitCounter from '@/components/VisitCounter'
import { EMAIL, PAGE_TARGETS, SITE_DESCRIPTION, SITE_PAGES, SITE_TITLE } from '@/lib/profile'
import { COLOPHON_PATH, SITE_URL } from '@/lib/content'

// Every page is re-rendered at most once a day, so figures worked out from the date (the years of experience,
// lib/content.ts) move on without a deploy. The lowest revalidate in a route wins, so this covers every page.
export const revalidate = 86400

// Self-hosted (not next/font/google): a font-fetch failure would otherwise be
// a build-time or first-paint dependency on Google's servers, and typography
// carries this site's entire design. Files in public/fonts are the Google
// Fonts `latin`-subset WOFF2s for Newsreader (variable, upright + italic,
// full weight range) and IBM Plex Mono (400/500/600) — the same families,
// weights, and styles the original Google Fonts `<link>` requested.
const newsreader = localFont({
  src: [
    { path: '../public/fonts/newsreader-normal-variable.woff2', style: 'normal', weight: '200 800' },
    { path: '../public/fonts/newsreader-italic-variable.woff2', style: 'italic', weight: '200 800' },
  ],
  variable: '--font-newsreader',
  display: 'swap',
})

// IBM Plex Mono is used for tags, labels, and folios at 400/500/600 (see
// `font-normal` / `font-medium` / `font-semibold` usage on font-mono text).
const ibmPlexMono = localFont({
  src: [
    { path: '../public/fonts/ibm-plex-mono-400.woff2', weight: '400', style: 'normal' },
    { path: '../public/fonts/ibm-plex-mono-500.woff2', weight: '500', style: 'normal' },
    { path: '../public/fonts/ibm-plex-mono-600.woff2', weight: '600', style: 'normal' },
  ],
  variable: '--font-ibm-plex-mono',
  display: 'swap',
})

const TITLE = SITE_TITLE

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: TITLE,
  description: SITE_DESCRIPTION,
  openGraph: {
    title: TITLE,
    description: SITE_DESCRIPTION,
    url: SITE_URL,
    siteName: 'Titus Lim',
    type: 'website',
    images: [
      {
        url: '/opengraph-image',
        width: 1200,
        height: 630,
        alt: 'Lim Hsien Yong (Titus) — I build AI systems, from architecture to the boardroom.',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: TITLE,
    description: SITE_DESCRIPTION,
    images: ['/opengraph-image'],
  },
  alternates: {
    canonical: SITE_URL,
  },
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="en" data-scroll-behavior="smooth" className={`${newsreader.variable} ${ibmPlexMono.variable}`}>
      <head>
        {/* Without JS the IntersectionObserver never fires; force reveals visible. */}
        <noscript>
          <style>{`.reveal,.reveal-soft{opacity:1!important;transform:none!important}`}</style>
        </noscript>
      </head>
      <body className="bg-paper text-ink font-serif antialiased">
        <Navigation />
        {children}
        {/* The drawer lives here, so it keeps the conversation while the visitor moves between pages.
            Only id, label, path and names cross to the client; copilot-only narrative stays server-side. */}
        <CopilotBubble
          targets={PAGE_TARGETS.map(({ id, label, path, tool, names }) => ({
            id,
            label,
            path,
            page: SITE_PAGES.find((p) => p.path === path)?.label ?? (path === COLOPHON_PATH ? 'Ask Titus' : undefined),
            ...(tool && { tool }),
            ...(names && { names }),
          }))}
          email={EMAIL}
        />
        {/* The host is a prop: importing lib/content in a client component would ship the article data. */}
        <VisitCounter host={new URL(SITE_URL).hostname} />
      </body>
    </html>
  )
}
