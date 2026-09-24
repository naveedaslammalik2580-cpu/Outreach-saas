'use client'

import { useState } from 'react'
import Link from 'next/link'
import type { Route } from 'next'
import useSWR from 'swr'
import { format } from 'date-fns'
import { EmptyState } from '@/components/ui/EmptyState'
import { ActivityRowSkeleton } from '@/components/ui/Skeleton'
import { apiRequest } from '@/lib/client/api'
import { API_ROUTES } from '@/lib/api/routes'
import { readItems } from '@/lib/client/shape'
import { useAuth } from '@/lib/context/auth-context'
import { STATUS_POLLING } from '@/lib/client/polling'

type ActivityKind =
  | 'email_sent' | 'email_failed' | 'email_uncertain' | 'email_opened' | 'email_bounced' | 'reply_received' | 'event'

interface ActivityEntry {
  id: string
  /** Absent on entries from an older server; treated as a generic event. */
  kind?: ActivityKind
  action: string
  description: string
  createdAt: string
  user?: { name: string }
  brand?: { id: string; name: string } | null
  href?: string
}

const KIND_STYLE: Record<ActivityKind, { icon: string; tone: string }> = {
  email_sent: { icon: '📤', tone: 'bg-[rgba(79,142,247,0.1)] text-accent' },
  email_failed: { icon: '⚠', tone: 'bg-[rgba(239,68,68,0.1)] text-danger' },
  email_uncertain: { icon: '?', tone: 'bg-[rgba(245,158,11,0.1)] text-warning' },
  email_opened: { icon: '👁', tone: 'bg-[rgba(16,185,129,0.1)] text-success' },
  email_bounced: { icon: '↩', tone: 'bg-[rgba(239,68,68,0.1)] text-danger' },
  reply_received: { icon: '💬', tone: 'bg-[rgba(16,185,129,0.1)] text-success' },
  event: { icon: '◆', tone: 'bg-[rgba(79,142,247,0.1)] text-accent' },
}

const styleFor = (kind: ActivityKind | undefined) =>
  (kind && Object.prototype.hasOwnProperty.call(KIND_STYLE, kind) ? KIND_STYLE[kind] : KIND_STYLE.event)

/** Rows shown before "View all". */
const PREVIEW_COUNT = 10

/**
 * The dashboard's Recent Activity section (formerly the /activity page).
 *
 * The feed is fetched once — the same 50 entries the page used to show — and
 * the first ten are shown. "View all" expands the rest in place, in a list that
 * scrolls inside the card so the dashboard itself stays short.
 */
export function RecentActivity() {
  const { isAdmin } = useAuth()
  const [expanded, setExpanded] = useState(false)
  const { data, isLoading, error } = useSWR(
    'activity-feed',
    () => apiRequest<ActivityEntry[]>('GET', `${API_ROUTES.activity}?limit=50`),
    STATUS_POLLING,
  )

  // `readItems` accepts a bare array or an `{ items }` envelope, and returns []
  // for anything else rather than throwing inside render.
  const entries = readItems<ActivityEntry>(data?.data)
  const loadError = error ? 'Failed to load activity.' : data?.error ?? null
  const visible = expanded ? entries : entries.slice(0, PREVIEW_COUNT)
  const hasMore = entries.length > PREVIEW_COUNT

  return (
    <section aria-labelledby="recent-activity-heading" className="mt-8">
      <div className="flex items-end justify-between gap-3 mb-3">
        <div>
          <h2 id="recent-activity-heading" className="text-lg font-semibold tracking-tight text-ink">Recent Activity</h2>
          <p className="text-xs text-muted mt-0.5">
            {isAdmin
              ? 'Emails sent, replies and status changes across your workspace'
              : 'Your emails sent, replies and status changes'}
          </p>
        </div>
        {hasMore && (
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls="recent-activity-list"
            onClick={() => setExpanded((value) => !value)}
            className="text-sm text-accent hover:underline shrink-0"
          >
            {expanded ? 'Show less' : `View all (${entries.length})`}
          </button>
        )}
      </div>

      {loadError && <p role="alert" className="text-danger text-sm mb-4">{loadError}</p>}

      {isLoading && (
        <div className="bg-bg2 border border-border rounded-card divide-y divide-border">
          {Array.from({ length: 4 }).map((_, i) => <ActivityRowSkeleton key={i} />)}
        </div>
      )}

      {!isLoading && !loadError && entries.length === 0 && (
        <EmptyState
          icon="📋"
          title="No activity yet"
          description="Emails you send, replies you receive and changes such as opens and bounces will appear here."
        />
      )}

      {!isLoading && !loadError && entries.length > 0 && (
        <ul
          id="recent-activity-list"
          className={`bg-bg2 border border-border rounded-card divide-y divide-border ${expanded ? 'max-h-[36rem] overflow-y-auto' : ''}`}
        >
          {visible.map((entry) => {
            const style = styleFor(entry.kind)
            const body = (
              <>
                <div className={`w-8 h-8 rounded-lg flex items-center justify-center text-sm flex-shrink-0 ${style.tone}`} aria-hidden="true">
                  {style.icon}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold text-ink">{entry.action}</p>
                  <p className="text-xs text-muted mt-0.5 break-words">{entry.description}</p>
                  {(entry.user || entry.brand) && (
                    <p className="text-xs text-muted mt-1">
                      {entry.user && <>by {entry.user.name}</>}
                      {entry.user && entry.brand && ' · '}
                      {entry.brand && entry.brand.name}
                    </p>
                  )}
                </div>
                <time dateTime={entry.createdAt} className="text-xs text-muted font-mono flex-shrink-0 sm:ml-auto">
                  {format(new Date(entry.createdAt), 'MMM d, HH:mm')}
                </time>
              </>
            )
            const row = 'px-4 sm:px-6 py-4 flex flex-col sm:flex-row items-start gap-3 sm:gap-4'
            return (
              <li key={entry.id}>
                {entry.href
                  ? <Link href={entry.href as Route} className={`${row} hover:bg-bg3 transition-colors`}>{body}</Link>
                  : <div className={row}>{body}</div>}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
