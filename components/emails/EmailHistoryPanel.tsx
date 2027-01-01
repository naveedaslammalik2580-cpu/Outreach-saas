'use client'

import { useState } from 'react'
import './email-history.css'
import { LineIcon } from '@/components/ui/LineIcon'
import { LoadError } from '@/components/ui/LoadError'
import useSWR from 'swr'
import { format } from 'date-fns'
import { UncertainSends } from '@/components/emails/UncertainSends'
import { Badge } from '@/components/ui/Badge'
import { useAuth } from '@/lib/context/auth-context'
import { listEmails, type EmailLog } from '@/lib/client/emails'
import { getMembers, MEMBERS_KEY } from '@/lib/client/workspace'
import { leadDisplayName } from '@/lib/names/leadName'
import { STATUS_POLLING } from '@/lib/client/polling'

type Bucket = 'sent' | 'opened' | 'clicked' | 'replied' | 'failed' | 'uncertain'

const FILTERS: { value: Bucket | 'all'; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'sent', label: 'Sent' },
  { value: 'opened', label: 'Opened' },
  { value: 'clicked', label: 'Clicked' },
  { value: 'replied', label: 'Replied' },
  { value: 'failed', label: 'Failed' },
  { value: 'uncertain', label: 'Unconfirmed' },
]

/**
 * Which of the six buckets an email sits in, by how far it got. The status
 * column moves forward as events land (SENT → OPENED → REPLIED), and the
 * timestamps record the same moments, so either signal counts: a reply means
 * it was also opened, and a bounce is a failure.
 */
function bucketOf(e: EmailLog): Bucket {
  // Outcome first: an uncertain attempt may have been delivered and must
  // never be counted as a definite failure (or as sent).
  if (e.outcome === 'UNCERTAIN') return 'uncertain'
  if (e.status === 'FAILED' || e.status === 'BOUNCED' || e.bouncedAt) return 'failed'
  if (e.status === 'REPLIED' || e.repliedAt) return 'replied'
  if (e.status === 'CLICKED' || e.clickedAt) return 'clicked'
  if (e.status === 'OPENED' || e.openedAt) return 'opened'
  return 'sent'
}

const BADGE: Record<string, { variant: 'info' | 'warning' | 'success' | 'danger' | 'neutral'; label: string }> = {
  SCHEDULED: { variant: 'neutral', label: 'Scheduled' },
  SENT: { variant: 'info', label: 'Sent' },
  DELIVERED: { variant: 'success', label: 'Delivered' },
  OPENED: { variant: 'success', label: 'Opened' },
  CLICKED: { variant: 'success', label: 'Clicked' },
  REPLIED: { variant: 'success', label: 'Replied' },
  BOUNCED: { variant: 'danger', label: 'Bounced' },
  FAILED: { variant: 'danger', label: 'Failed' },
  PENDING: { variant: 'neutral', label: 'Pending' },
}

const emailStatusBadge = (status: string, outcome?: string) => {
  if (outcome === 'UNCERTAIN') {
    return <Badge variant="warning" label="Unconfirmed — may have been delivered" />
  }
  const badge = BADGE[status] ?? { variant: 'neutral' as const, label: status }
  return <Badge variant={badge.variant} label={badge.label} />
}

/**
 * The Email History tab of the Outreach page. Admin-only: the page leaves the
 * tab out for a member, and this renders nothing and requests nothing for one
 * who reaches it anyway. The API authorises independently.
 */
export function EmailHistoryPanel() {
  const { loading, isAdmin } = useAuth()
  const [userFilter, setUserFilter] = useState('')
  const [filter, setFilter] = useState<Bucket | 'all'>('all')
  const [search, setSearch] = useState('')

  const { data: membersData } = useSWR(isAdmin ? MEMBERS_KEY : null, getMembers)

  // Admin-only data: not requested at all for a member.
  const { data, error, isLoading, mutate } = useSWR(
    isAdmin ? ['admin-emails', userFilter] : null,
    () => listEmails(200, undefined, userFilter || undefined),
    STATUS_POLLING,
  )

  if (loading) return null
  if (!isAdmin) return null

  const emails = data?.data?.items ?? []

  // Counts over the loaded emails (newest 200 for the chosen user filter).
  const stats: Record<Bucket, number> = { sent: 0, opened: 0, clicked: 0, replied: 0, failed: 0, uncertain: 0 }
  for (const e of emails) stats[bucketOf(e)] += 1

  const query = search.trim().toLowerCase()
  const visible = emails.filter((e) => {
    if (filter !== 'all' && bucketOf(e) !== filter) return false
    if (!query) return true
    const haystack = [
      e.lead ? leadDisplayName({ ...e.lead, email: e.to }) : '',
      e.to,
      e.subject,
      e.sentBy?.name ?? '',
    ].join(' ').toLowerCase()
    return haystack.includes(query)
  })

  return (
    <>
      {/*
        Attempts whose provider outcome is unknown. Kept on this tab rather
        than hidden in settings, because it is email history that needs a
        person's judgement. Renders nothing when there is nothing unresolved.
        Admin-only, like the rest of this tab.
      */}
      <UncertainSends />

      <section className="email-history rounded-2xl border border-border bg-bg2 shadow-sm" aria-labelledby="history-heading">
        <header className="border-b border-border p-4 sm:p-5">
          <div className="history-toolbar">
            <div>
              <h2 id="history-heading" className="text-lg font-semibold text-ink">Email history</h2>
              <p id="history-scope" className="mt-1 text-sm text-muted">Search and counts cover the latest 200 emails{userFilter ? ' for this user' : ''}.</p>
            </div>
            <div className="history-fields">
              <div className="relative min-w-0">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted">
                  <LineIcon name="search" size={17} />
                </span>
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search name, email or subject"
                  aria-label="Search email history"
                  aria-describedby="history-scope"
                  className="h-11 w-full rounded-lg border border-border bg-bg2 pl-10 pr-3 text-sm text-ink placeholder-muted focus:border-accent focus:ring-2 focus:ring-accent/15"
                />
              </div>
              <select
                aria-label="Filter email history by member"
                value={userFilter}
                onChange={(e) => setUserFilter(e.target.value)}
                className="h-11 w-full min-w-0 cursor-pointer truncate rounded-lg border border-border bg-bg2 px-3 text-sm text-ink focus:border-accent focus:ring-2 focus:ring-accent/15"
              >
                <option value="">All users</option>
                {(membersData?.data ?? []).map((m) => (
                  <option key={m.id} value={m.id}>{m.name}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="history-statuses mt-4" role="group" aria-label="Filter email history">
            {FILTERS.map((f) => (
              <button
                key={f.value}
                type="button"
                aria-pressed={filter === f.value}
                onClick={() => setFilter(f.value)}
                className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border px-3 text-sm font-medium transition-colors ${
                  filter === f.value
                    ? 'border-accent/20 bg-[#efecff] text-accent'
                    : 'border-border text-muted hover:bg-bg hover:text-ink'
                }`}
              >
                {f.label}
                {data?.data && <span className="text-xs tabular-nums">{f.value === 'all' ? emails.length : stats[f.value]}</span>}
              </button>
            ))}
          </div>
        </header>

        {error || data?.error ? (
          <div className="p-4"><LoadError subject="email history" retry={() => void mutate()} /></div>
        ) : isLoading ? (
          <div className="divide-y divide-border" role="status" aria-label="Loading emails">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="animate-pulse p-5">
                <div className="h-4 w-1/3 rounded bg-border/60" />
                <div className="mt-2 h-3 w-1/2 rounded bg-border/40" />
              </div>
            ))}
          </div>
        ) : visible.length === 0 ? (
          <div className="px-4 py-12 text-center" role="status">
            <p className="text-sm font-semibold text-ink">
              {filter !== 'all' || query || userFilter ? 'No emails match your filters' : 'No emails yet'}
            </p>
            {(filter !== 'all' || query || userFilter) && (
              <button type="button" className="mt-3 text-sm font-medium text-accent hover:underline"
                onClick={() => { setFilter('all'); setSearch(''); setUserFilter('') }}>
                Clear filters
              </button>
            )}
          </div>
        ) : (
          <ul className="divide-y divide-border" aria-label="Email history results">
            {visible.map((e) => {
              const leadName = e.lead ? leadDisplayName({ ...e.lead, email: e.to }) : e.to
              return (
                <li key={e.id} className="history-row px-4 py-4 sm:px-5">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-ink" title={leadName}>{leadName}</p>
                    {leadName !== e.to && <p className="mt-1 truncate text-xs text-muted" title={e.to}>{e.to}</p>}
                  </div>
                  <div className="min-w-0">
                    <p className="truncate text-sm text-ink" title={e.subject || undefined}>{e.subject || '(No subject)'}</p>
                    {e.sentBy?.name && <p className="mt-1 truncate text-xs text-muted">Sent by {e.sentBy.name}</p>}
                  </div>
                  <div className="history-meta">
                    {emailStatusBadge(e.status, e.outcome)}
                    <time className="text-xs tabular-nums text-muted" dateTime={new Date(e.createdAt).toISOString()}>
                      {format(new Date(e.createdAt), 'MMM d, HH:mm')}
                    </time>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </>
  )
}
