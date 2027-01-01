'use client'

/**
 * Inbound mail that could not be attached to a conversation — the Replies
 * page's "Unmatched" tab, shown to admins only.
 *
 * Read-only apart from marking rows reviewed. Nothing here can attribute a
 * message to a lead; that decision belongs to the inbound resolver.
 *
 * The body is rendered as plain text into a `<pre>`. The stored HTML part is
 * never requested or returned, so a sender's markup has no way to execute in an
 * admin's session. Which rows appear is decided on the server: only mail whose
 * sender resolves unambiguously to this admin's workspace.
 */
import { useState } from 'react'
import useSWR from 'swr'
import { format } from 'date-fns'
import toast from 'react-hot-toast'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import { EmptyState } from '@/components/ui/EmptyState'
import { Pagination } from '@/components/ui/Pagination'
import {
  listUnmatchedReplies,
  markAllUnmatchedReviewed,
  markUnmatchedReviewed,
  type UnmatchedReply,
} from '@/lib/client/unmatchedReplies'

/** Why the resolver could not place a message, in words an operator can act on. */
const REASONS: Record<string, string> = {
  'sender-mismatch': 'Different sender. Verify the sender independently before recording a reply.',
  'auto-reply': 'Automatic response. Check the return date before deciding whether to pause outreach.',
  'delivery-status': 'Delivery report. Check the address and delivery history before sending again.',
  'duplicate-other-conversation': 'Already linked to a different conversation. Check the original thread.',
  'no-threading-headers': 'No reply token or threading headers — probably a new message, not a reply',
  'no-matching-message': 'Addressed like a reply, but no message we sent matches it',
  'no-workspace-on-originating': 'The matched message has no workspace recorded',
  'headers-unavailable': 'The message could not be fetched from Resend, so its headers were never read',
}

const TH = 'px-4 py-3 text-left text-xs font-medium uppercase tracking-wide text-muted whitespace-nowrap'

export function UnmatchedRepliesPanel() {
  const [page, setPage] = useState(1)
  const [includeReviewed, setIncludeReviewed] = useState(false)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [marking, setMarking] = useState<string | null>(null)
  const [markingAll, setMarkingAll] = useState(false)

  const { data, error, isLoading, mutate } = useSWR(
    ['unmatched-replies', page, includeReviewed],
    () => listUnmatchedReplies(page, includeReviewed),
  )

  const rows: UnmatchedReply[] = data?.data?.items ?? []
  const loadError = data?.error ?? (error ? 'Could not load unmatched replies.' : null)
  const unreviewedOnPage = rows.filter((r) => !r.reviewed).length

  const handleMark = async (id: string) => {
    setMarking(id)
    const { error: err } = await markUnmatchedReviewed(id)
    setMarking(null)
    if (err) { toast.error(err); return }
    toast.success('Marked reviewed')
    void mutate()
  }

  const handleMarkAll = async () => {
    if (!window.confirm('Mark all available messages across all pages as reviewed? This does not stop follow-ups or record replies.')) return
    setMarkingAll(true)
    const { data: result, error: err } = await markAllUnmatchedReviewed()
    setMarkingAll(false)
    if (err) { toast.error(err); return }
    const count = result?.count ?? 0
    toast.success(count === 0 ? 'Nothing left to review' : `Marked ${count} ${count === 1 ? 'message' : 'messages'} reviewed`)
    setPage(1)
    void mutate()
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <p className="text-xs text-muted max-w-2xl">
          Mail that reached the reply address but could not be matched to a message we sent. Only
          messages from senders who are leads in this workspace appear; anything that cannot be
          placed unambiguously is kept but not shown. Reviewing does not stop follow-ups. For a verified human reply, open the lead and choose Record external reply.
        </p>
        <div className="flex gap-2 shrink-0">
          <Button variant="secondary" size="sm" onClick={() => { setIncludeReviewed((v) => !v); setPage(1) }}>
            {includeReviewed ? 'Hide reviewed' : 'Show reviewed'}
          </Button>
          <Button size="sm" loading={markingAll} disabled={unreviewedOnPage === 0} onClick={() => void handleMarkAll()}>
            Mark all reviewed
          </Button>
        </div>
      </div>

      {loadError && (
        <div role="alert" className="rounded-lg bg-[rgba(239,68,68,0.08)] border border-[rgba(239,68,68,0.25)] px-3 py-2 text-sm text-danger">
          {loadError}
        </div>
      )}

      {isLoading ? (
        <div className="space-y-2" aria-live="polite" aria-label="Loading unmatched replies">
          {Array.from({ length: 3 }).map((_, i) => <div key={i} className="h-14 rounded-card bg-bg2 animate-pulse" />)}
        </div>
      ) : rows.length === 0 && !loadError ? (
        <EmptyState
          icon="replies"
          title="Nothing to review"
        />
      ) : (
        <div className="overflow-x-auto rounded-card border border-border bg-bg2">
          <table className="w-full text-sm">
            <thead className="bg-bg3">
              <tr className="border-b border-border">
                <th className={TH}>Received</th>
                <th className={TH}>From</th>
                <th className={TH}>Subject</th>
                <th className={TH}>Why unmatched</th>
                <th className={TH}>Status</th>
                <th className={TH}><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="border-b border-border last:border-0 align-top">
                  <td className="px-4 py-3 whitespace-nowrap text-muted">
                    {format(new Date(row.receivedAt), 'MMM d, yyyy HH:mm')}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-accent break-all">{row.fromEmail}</td>
                  <td className="px-4 py-3 text-ink">
                    <button
                      type="button"
                      onClick={() => setExpanded(expanded === row.id ? null : row.id)}
                      aria-expanded={expanded === row.id}
                      className="text-left underline-offset-2 hover:underline"
                    >
                      {row.subject || '(no subject)'}
                    </button>
                    {expanded === row.id && (
                      <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg border border-border bg-bg3 p-3 font-sans text-xs text-muted">
                        {row.bodyText?.trim() || 'No text body was captured for this message.'}
                      </pre>
                    )}
                  </td>
                  <td className="px-4 py-3 text-xs text-muted max-w-[22rem]">
                    {REASONS[row.reason] ?? row.reason}
                  </td>
                  <td className="px-4 py-3">
                    {row.reviewed
                      ? <Badge variant="success" label={row.reviewedByName ? `Reviewed · ${row.reviewedByName}` : 'Reviewed'} />
                      : <Badge variant="warning" label="Needs review" />}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {!row.reviewed && (
                      <Button size="sm" variant="secondary" loading={marking === row.id} onClick={() => void handleMark(row.id)}>
                        Mark reviewed
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data?.data?.pagination && data.data.pagination.totalPages > 1 && (
        <Pagination
          page={data.data.pagination.page}
          totalPages={data.data.pagination.totalPages}
          total={data.data.pagination.total}
          limit={data.data.pagination.limit}
          onChange={setPage}
        />
      )}
    </div>
  )
}
