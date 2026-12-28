'use client'

import { useState } from 'react'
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
 * Which of the five buckets an email sits in, by how far it got. The status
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
  const { data, error, isLoading } = useSWR(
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

      <div className="mb-5">
        <h2 className="text-lg font-semibold tracking-tight text-ink">Email history</h2>
        <p className="mt-1 text-sm text-muted">Search and counts cover the latest 200 emails for the selected user filter.</p>
      </div>
      <div className="flex gap-2 flex-wrap items-center mb-4" role="group" aria-label="Filter email history">
        {FILTERS.map((f) => (
          <button
            key={f.value}
            type="button"
            aria-pressed={filter === f.value}
            onClick={() => setFilter(f.value)}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium min-h-[32px] transition-colors ${
              filter === f.value
                ? 'bg-accent/15 text-accent border border-accent/40'
                : 'text-muted border border-border hover:text-ink'
            }`}
          >
            {f.label}
          </button>
        ))}
        <select
          aria-label="Filter email history by member"
          value={userFilter}
          onChange={(e) => setUserFilter(e.target.value)}
          className="px-3 py-1.5 rounded-lg text-sm bg-bg2 border border-border text-ink outline-none focus:border-accent cursor-pointer min-h-[32px]"
        >
          <option value="">All users</option>
          {(membersData?.data ?? []).map((m) => (
            <option key={m.id} value={m.id}>{m.name}</option>
          ))}
        </select>
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search email..."
          aria-label="Search email history"
          className="ml-auto w-full sm:w-56 px-3 py-1.5 rounded-lg text-sm bg-bg2 border border-border text-ink placeholder-muted outline-none focus:border-accent"
        />
      </div>

      <div className="grid grid-cols-3 sm:grid-cols-5 gap-2 mb-4">
        {FILTERS.slice(1).map((f) => (
          <div key={f.value} className="rounded-xl border border-border bg-bg2 px-3 py-2 text-center">
            <p className="text-lg font-semibold text-ink leading-tight">{stats[f.value as Bucket]}</p>
            <p className="text-xs text-muted">{f.label}</p>
          </div>
        ))}
      </div>

      {error && <p className="text-danger text-sm mb-4">Failed to load emails.</p>}

      {isLoading ? (
        <div className="flex flex-col gap-2" aria-label="Loading emails">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="rounded-xl border border-border bg-bg2 px-4 py-3 animate-pulse">
              <div className="h-4 w-1/3 rounded bg-border/60" />
              <div className="h-3 w-1/2 rounded bg-border/40 mt-2" />
            </div>
          ))}
        </div>
      ) : visible.length === 0 ? (
        <div className="rounded-xl border border-border bg-bg2 px-4 py-6 text-center">
          <p className="text-sm font-semibold text-ink">
            {emails.length === 0 ? 'No emails yet' : 'No emails match'}
          </p>
        </div>
      ) : (
        <ul className="flex flex-col gap-2">
          {visible.map((e) => {
            const leadName = e.lead ? leadDisplayName({ ...e.lead, email: e.to }) : e.to
            return (
              <li key={e.id} className="rounded-xl border border-border bg-bg2 px-4 py-3">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-semibold text-ink truncate">
                    {leadName}{e.subject ? ` — ${e.subject}` : ''}
                  </span>
                  <span className="ml-auto">{emailStatusBadge(e.status, e.outcome)}</span>
                </div>
                <p className="text-xs text-muted mt-1 truncate">
                  <span className="font-mono">{e.to}</span>
                  {e.sentBy?.name ? ` · Sent by ${e.sentBy.name}` : ''}
                  {` · ${format(new Date(e.createdAt), 'MMM d, HH:mm')}`}
                </p>
              </li>
            )
          })}
        </ul>
      )}
    </>
  )
}
