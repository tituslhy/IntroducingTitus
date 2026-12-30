import RiseIn from '@/components/tiles/RiseIn'
import type { Project } from '@/lib/profile'
import { figureKey, secondaryKey } from '@/lib/projects'
import styles from './SiteArchitecture.module.css'

export function SiteTitle({ project }: Readonly<{ project: Project }>) {
  return (
    <div data-tech={figureKey(project)} className={`glow-tile bg-ink text-paper ${styles.cover}`}>
      <div>
        <div className={styles.figure}><RiseIn figure={project.figure.value} /></div>
        <p className="italic">{project.caption}</p>
        <span data-tech={secondaryKey(project)} className={styles.count}>
          {project.secondary.value} {project.secondary.label}
        </span>
      </div>
      <dl className={styles.entries}>
        <div><dt>Website</dt><dd>Ask me here.</dd></div>
        <div><dt>A2A</dt><dd>Let your agent ask mine.</dd></div>
        <div><dt>MCP</dt><dd>Give your agent the sources.</dd></div>
      </dl>
    </div>
  )
}

export function SiteMaintenance() {
  return (
    <div className={styles.scene}>
      <svg className={styles.map} viewBox="0 0 330 326" role="img" aria-label="I label a GitHub issue. For a bug the agent proposes a tested fix for review. For a feature it asks questions and waits for my approval before writing a plan.">
        <path d="M165 45 V66 M82 91 V74 Q82 66 90 66 H240 Q248 66 248 74 V91 M82 131 V173 M248 131 V173 M82 230 V270 M248 230 V270" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <g data-lit="true">
          <rect x="64" y="3" width="202" height="42" rx="21" />
          <text x="165" y="31">I label an issue</text>
        </g>
        <g>
          <rect x="4" y="91" width="156" height="40" rx="9" />
          <text className={styles.note} x="82" y="115">agent:bug</text>
          <rect x="170" y="91" width="156" height="40" rx="9" />
          <text className={styles.note} x="248" y="115">agent:feature</text>
        </g>
        <g data-lit="true">
          <rect x="4" y="173" width="156" height="57" rx="9" />
          <text x="82" y="197">Fix the bug</text>
          <text className={styles.note} x="82" y="216">Lint, test, build</text>
          <rect x="170" y="173" width="156" height="57" rx="9" />
          <text x="248" y="197">Ask questions</text>
          <text className={styles.note} x="248" y="216">I approve scope</text>
          <rect x="4" y="270" width="156" height="50" rx="9" />
          <text x="82" y="302">Pull request</text>
          <rect x="170" y="270" width="156" height="50" rx="9" />
          <text x="248" y="302">Task list</text>
        </g>
      </svg>
      <div>
        <p className="m-0 font-mono text-[11px] uppercase tracking-[0.14em] text-amber-hi">GitHub Actions · Issues</p>
        <p className={styles.title}>Who fixes the site?</p>
        <p className={styles.copy}>
          When the navigation bar took too long to reappear, my issue agent fixed it in pull request #14. For a feature, it asks me questions and waits for my approval before writing a plan.
        </p>
      </div>
    </div>
  )
}
