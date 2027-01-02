'use client'

import { useContext } from 'react'
import { ProjectorStep } from './Projector'
import { routes } from './site-routes'
import styles from './SiteArchitecture.module.css'

export default function SiteMap({ articles }: Readonly<{ articles: number }>) {
  const step = useContext(ProjectorStep)
  const { id: route, label, title, text } = routes[step]
  const agent = route === 'web' || route === 'a2a'
  const search = route !== 'publishing'
  // The library lights last: after the agent and the search, after the search alone, or straight from a new post.
  let libraryStage = 2
  if (agent) libraryStage = 4
  else if (search) libraryStage = 3
  return (
    <div className={styles.scene}>
      <svg className={styles.map} viewBox="0 0 330 326" role="img" aria-label="The website and A2A use Ask Titus. MCP goes directly to Jev. All three search the same library, updated through GitHub Actions.">
        <g key={route} className={styles.flow}>
          <g fill="none" stroke="currentColor" strokeWidth="1.5">
            <path data-lit={route === 'web'} d="M54 46 V55 Q54 63 62 63 H110" />
            <path data-lit={route === 'a2a'} d="M165 46 V55 Q165 63 157 63 H110" />
            <path data-stage="2" data-lit={agent} d="M110 63 V81 M110 135 V144 Q110 152 118 152 H165" />
            <path data-lit={route === 'mcp'} d="M276 46 V144 Q276 152 268 152 H165" />
            <path data-stage={agent ? 3 : 2} data-lit={search} d="M165 152 V170 M165 210 V230" />
            <path data-lit={!search} d="M165 292 V270 m-5 5 5-5 5 5" />
          </g>
          {(['web', 'a2a', 'mcp'] as const).map((entry, i) => (
            <g key={entry} data-lit={route === entry} transform={`translate(${i * 111} 2)`}>
              <rect x="3" width="102" height="44" rx="10" />
              <text x="54" y="30">{entry === 'web' ? 'Website' : entry.toUpperCase()}</text>
            </g>
          ))}
          <g data-lit={agent} data-stage="2">
            <rect x="3" y="81" width="214" height="54" rx="10" />
            <text x="110" y="104">Ask Titus</text>
            <text className={styles.note} x="110" y="122">Profile + agent loop</text>
          </g>
          <g data-lit={search} data-stage={agent ? 3 : 2}>
            <rect x="3" y="170" width="324" height="40" rx="10" />
            <text x="165" y="197">Jev search</text>
          </g>
          <g data-lit="true" data-stage={libraryStage}>
            <rect x="3" y="230" width="324" height="40" rx="20" />
            <text x="165" y="257">{articles} articles</text>
          </g>
          <g data-lit={!search}>
            <rect x="76" y="292" width="178" height="32" rx="8" strokeDasharray="4 3" />
            <text className={styles.note} x="165" y="312">GitHub Actions</text>
          </g>
        </g>
      </svg>
      <div key={route} className={styles.story}>
        <p className="m-0 font-mono text-[11px] uppercase tracking-[0.14em] text-amber-hi">{label}</p>
        <p className={styles.title}>{title}</p>
        <p className={styles.copy}>{text}</p>
      </div>
    </div>
  )
}
