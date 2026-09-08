'use client'

/**
 * Predictable "back to the list" navigation for detail pages.
 *
 * Uses a fixed internal destination rather than history or a caller-supplied
 * return URL, so it always lands somewhere safe and expected. Any list state
 * worth keeping is passed as an explicit `query` the page controls.
 */
import Link from 'next/link'
import type { Route } from 'next'

interface Props {
  /** Internal path only, e.g. "/leads". */
  href: string
  label: string
}

export function BackLink({ href, label }: Props) {
  // Guard against anything that could leave the app.
  const safeHref = href.startsWith('/') && !href.startsWith('//') ? href : '/dashboard'

  return (
    <Link
      href={safeHref as Route}
      className="inline-flex items-center gap-1.5 text-xs text-muted hover:text-[#f0f0f8] transition-colors mb-4 min-h-[32px]"
    >
      <span aria-hidden="true">←</span>
      {label}
    </Link>
  )
}
