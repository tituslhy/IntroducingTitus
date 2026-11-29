'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'
import StaffPasses, { type Pass } from '@/components/experience/StaffPasses'
import { ROLE_LIST_ID, isRoleId } from '@/lib/page-stops'
import { REVEAL_EVENT, SHOW_EVENT, takePendingShow, type ShowDetail } from '@/lib/reveal'

/**
 * The staff passes and the roles under them. One role shows at a time, the picked pass's, right under
 * the desk; "Show all roles" lists every one (newest first), and picking a pass then jumps to it.
 * Ask Titus may pick up several passes at once (an answer about Illumina and UOB): each of their roles shows,
 * newest first, until the visitor picks one pass again.
 * Hidden roles stay in the page (`hidden`), so the results row and Ask Titus can still find them.
 */
export default function PassDesk({
  passes,
  name,
  roles,
}: {
  /** Oldest first, as they lie on the desk. */
  passes: Pass[]
  name: { preferred: string; full: string }
  /** Newest first, as they're listed. */
  roles: { slug: string; entry: ReactNode }[]
}) {
  const [picked, setPicked] = useState<string[]>(() => {
    const newest = passes.at(-1)?.slug
    return newest ? [newest] : []
  })
  const [all, setAll] = useState(false)
  const list = useRef<HTMLDivElement>(null)
  const toggleRef = useRef<HTMLButtonElement>(null)

  const roleKey = roles.map((r) => r.slug).join(' ')

  // Something scrolling to a hidden role (lib/reveal) asks for it: show that role instead.
  // Ask Titus pointing at roles (SHOW_EVENT, or waiting from just before this page mounted) picks up all their passes.
  useEffect(() => {
    const el = list.current
    if (!el) return
    const slugs = new Set(roleKey.split(' '))
    const named = (ids: string[]) =>
      ids.filter(isRoleId).map((id) => id.slice('role-'.length)).filter((slug) => slugs.has(slug))
    const wantsRoles = (ids: string[]) => named(ids).length > 0
    const showRoles = (ids: string[]) => {
      const want = [...new Set(named(ids))]
      if (want.length) setPicked(want)
    }
    const onReveal = (e: Event) => {
      const slug = (e as CustomEvent<string>).detail
      if (slug) setPicked([slug])
    }
    const onShow = (e: Event) => {
      takePendingShow(wantsRoles) // handled here, so it isn't replayed when the desk mounts again
      showRoles((e as CustomEvent<ShowDetail>).detail?.ids ?? [])
    }
    el.addEventListener(REVEAL_EVENT, onReveal)
    el.addEventListener(SHOW_EVENT, onShow)
    const waiting = takePendingShow(wantsRoles)
    if (waiting) showRoles(waiting)
    return () => {
      el.removeEventListener(REVEAL_EVENT, onReveal)
      el.removeEventListener(SHOW_EVENT, onShow)
    }
  }, [roleKey])

  // Ask Titus pointing at "all-roles" (the toggle) lists every role. The request can come as an event, or be
  // waiting from just before this page finished mounting.
  useEffect(() => {
    const el = toggleRef.current
    if (!el) return
    const wantsAll = (ids: string[]) => ids.includes('all-roles')
    const show = (ids: string[]) => {
      if (wantsAll(ids)) setAll(true)
    }
    const onShow = (e: Event) => {
      takePendingShow(wantsAll) // handled here, so it isn't replayed when the desk mounts again
      show((e as CustomEvent<ShowDetail>).detail?.ids ?? [])
    }
    el.addEventListener(SHOW_EVENT, onShow)
    const waiting = takePendingShow(wantsAll)
    if (waiting) show(waiting)
    return () => el.removeEventListener(SHOW_EVENT, onShow)
  }, [])

  // The visitor's own pick is always one pass, even after Ask Titus picked up several.
  const pick = (slug: string) => {
    setPicked([slug])
    if (!all) return
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    document.getElementById(`role-${slug}`)?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' })
  }

  const toggle = (
    <button
      ref={toggleRef}
      id="all-roles"
      type="button"
      aria-pressed={all}
      onClick={() => {
        // Back to one at a time: if Ask Titus had picked up several passes, keep only the newest of them, so the
        // button's word ("one") is what the visitor sees.
        if (all) setPicked((now) => {
          const newest = roles.find((r) => now.includes(r.slug))
          return newest ? [newest.slug] : now.slice(0, 1)
        })
        setAll((on) => !on)
      }}
      className="ml-auto rounded-full bg-ink px-4 py-2 font-mono text-[12px] text-paper transition-transform motion-safe:hover:-translate-y-[2px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber"
    >
      {all ? 'Show one at a time' : `Show all ${roles.length} roles ↓`}
    </button>
  )

  return (
    <>
      <StaffPasses passes={passes} name={name} picked={picked} onPick={pick} footer={toggle} />
      <div ref={list} id={ROLE_LIST_ID} className="mt-10">
        {roles.map((r) => (
          <div key={r.slug} data-reveal={r.slug} hidden={!all && !picked.includes(r.slug)}>
            {r.entry}
          </div>
        ))}
      </div>
    </>
  )
}
