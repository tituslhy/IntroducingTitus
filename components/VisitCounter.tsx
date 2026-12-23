'use client'

import { useCallback } from 'react'
import { Analytics, type BeforeSendEvent } from '@vercel/analytics/next'

/** Set in this browser by `?count=off`, so my own visits stay out of the figures. */
const OFF_KEY = 'visit-count-off'

/**
 * Says whether a page view is sent to Vercel Web Analytics, and with which URL: only on the production
 * host, not from a browser switched off, and never with a query string or hash.
 *
 * An ordinary visit writes nothing: the drawer says "Nothing is stored in your browser".
 */
export function countVisit(event: BeforeSendEvent, host: string): BeforeSendEvent | null {
  if (window.location.hostname !== host) return null

  const count = new URLSearchParams(window.location.search).get('count')
  // Storage can throw (private mode, site data blocked), even on the `localStorage` getter itself.
  try {
    if (count === 'off') window.localStorage.setItem(OFF_KEY, '1')
    if (count === 'on') window.localStorage.removeItem(OFF_KEY)
  } catch {
    // The switch can’t be saved or cleared; `?count=off` still drops this load, below.
  }

  let switchedOff = false
  try {
    switchedOff = window.localStorage.getItem(OFF_KEY) !== null
  } catch {
    // Unreadable means not switched off.
  }
  if (count === 'off' || switchedOff) return null

  const url = new URL(event.url, window.location.origin)
  return { ...event, url: url.origin + url.pathname }
}

export default function VisitCounter({ host }: { host: string }) {
  const beforeSend = useCallback((event: BeforeSendEvent) => countVisit(event, host), [host])
  return <Analytics beforeSend={beforeSend} />
}
