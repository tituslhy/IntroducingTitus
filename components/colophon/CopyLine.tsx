'use client'

import { useEffect, useRef, useState } from 'react'

/**
 * A line of text to copy (a URL, a command, a JSON snippet) with its copy button. The text wraps anywhere,
 * so a long URL or snippet never scrolls sideways on a phone.
 */
export default function CopyLine({ text, label }: Readonly<{ text: string; label: string }>) {
  const [copied, setCopied] = useState(false)
  const [failed, setFailed] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (timer.current) clearTimeout(timer.current)
    }
  }, [])

  const copy = () => {
    // No clipboard at all (an insecure page, say) fails the same way a refusal does.
    const write = navigator.clipboard?.writeText ? navigator.clipboard.writeText(text) : Promise.reject(new Error('no clipboard'))
    write
      .then(() => {
        // The clipboard can answer after the button is gone: don't set state or start a timer then.
        if (!mounted.current) return
        setFailed(false)
        setCopied(true)
        if (timer.current) clearTimeout(timer.current)
        timer.current = setTimeout(() => setCopied(false), 2000)
      })
      .catch(() => {
        // Clipboard unavailable or refused: say so, and point at the text, which is right there to select.
        if (!mounted.current) return
        setCopied(false)
        setFailed(true)
        if (timer.current) clearTimeout(timer.current)
        timer.current = setTimeout(() => setFailed(false), 4000)
      })
  }

  return (
    <div className="flex flex-wrap items-start gap-x-3 gap-y-2 rounded-[20px] bg-paper-deep px-4 py-3">
      <code className="min-w-0 flex-[1_1_240px] font-mono text-[12.5px] leading-[1.6] text-ink [overflow-wrap:anywhere]">{text}</code>
      <button
        type="button"
        onClick={copy}
        aria-label={copied ? `${label}: copied` : `Copy ${label}`}
        className="shrink-0 border border-ink bg-ink px-3 py-1.5 font-mono text-[11px] uppercase tracking-[0.1em] text-paper hover:border-amber hover:bg-amber"
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
      {failed && (
        <span role="status" className="basis-full font-mono text-[11.5px] leading-snug text-ink-soft">
          Couldn’t copy. Select the text above and copy it by hand.
        </span>
      )}
    </div>
  )
}
