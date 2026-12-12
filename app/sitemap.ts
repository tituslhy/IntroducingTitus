import type { MetadataRoute } from 'next'
import { A2A_PATH, COLOPHON_PATH, MCP_PATH, SITE_URL } from '@/lib/content'
import { SITE_PAGES } from '@/lib/profile'

// The front page, the pages in the nav (lib/profile.ts SITE_PAGES), the colophon, and its MCP and A2A pages.
export default function sitemap(): MetadataRoute.Sitemap {
  const lastModified = new Date()

  return [
    { url: SITE_URL, lastModified },
    ...SITE_PAGES.map(({ path }) => ({ url: `${SITE_URL}${path}`, lastModified })),
    { url: `${SITE_URL}${COLOPHON_PATH}`, lastModified },
    { url: `${SITE_URL}${MCP_PATH}`, lastModified },
    { url: `${SITE_URL}${A2A_PATH}`, lastModified },
  ]
}
