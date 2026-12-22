/** @type {import('next').NextConfig} */
const nextConfig = {
  images: { unoptimized: true },
  basePath: '',
  // `next dev` otherwise appends a "read the bundled docs" block to the tracked AGENTS.md on every start.
  // This repo's agent instructions live in CLAUDE.md, so keep Next from writing its own.
  agentRules: false,
  // Trimmed from a ~70-entry list that enumerated react-markdown/remark-gfm's
  // entire transitive dependency tree (micromark, mdast-util-*, unist-util-*,
  // etc). Next.js transpiles a listed package's own dependencies automatically,
  // so only the two packages actually imported directly (components/CopilotBubble.tsx)
  // need to be listed here. This is a conservative trim made without a full
  // `next build` in this session (build lockfile conflicts with concurrent
  // agents) — verify with a clean `npm run build` before relying on it, and
  // re-expand the list if that build reports an un-transpiled ESM package.
  transpilePackages: ['react-markdown', 'remark-gfm'],
  // The chat and fit routes read prompts/*.md at runtime with readFileSync
  // (nothing imports them), so tell Vercel to ship the folder with those
  // functions. Keys are route globs; values are globs from the project root.
  outputFileTracingIncludes: {
    '/api/chat': ['./prompts/**'],
    '/api/fit': ['./prompts/**'],
    '/api/a2a': ['./prompts/**'],
  },
  // The agent card lives at the well-known path A2A clients look for; the route is an ordinary app route.
  async rewrites() {
    return [{ source: '/.well-known/agent-card.json', destination: '/api/a2a/card' }]
  },
}

module.exports = nextConfig