'use client'

/**
 * Inbound mail that could not be attached to a conversation.
 *
 * Read-only apart from marking a row reviewed. Nothing here can attribute a
 * message to a lead — that decision belongs to the inbound resolver and is made
 * from the RFC Message-ID, never from a person's judgement about an address.
 *
 * The body is rendered as plain text into a `<pre>`. The stored HTML part is
 * never requested and never returned by the API, so there is nothing to
 * sanitise on this page and no path by which a sender's markup could execute:
 * this is unsolicited mail from outside the system, which is the last content
 * that should ever be injected into an admin's session.
 */
import { useState } from 'react'
import useSWR from 'swr'
import { format } from 'date-fns'
import { DashboardLayout } from '@/components/layout/DashboardLayout'
import { PageHeader } from '@/components/ui/PageHeader'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import { EmptyState } from '@/components/ui/EmptyState'
import { Pagination } from '@/components/ui/Pagination'
import { useAuth } from '@/lib/context/auth-context'
import {
  listUnmatchedReplies,
  markUnmatchedReviewed,
  type UnmatchedReply,
} from '@/lib/client/unmatchedReplies'
import toast from 'react-hot-toast'

/** Why the resolver could not place a message, in words an operator can act on. */
const REASONS: Record<string, string> = {
  'no-threading-headers': 'No In-Reply-To or References header — probably a new message, not a reply',
  'no-matching-message': 'Threading headers present, but no message we sent matches them',
  'no-workspace-on-originating': 'The matched message has no workspace recorded',
  'headers-unavailable': 'The message could not be fetched from Resend, so its threading headers were never read',
}

export default function UnmatchedRepliesPage() {
  const { isAdmin } = useAuth()
  const [page, setPage] = useState(1)
  const [includeReviewed, setIncludeReviewed] = useState(false)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [marking, setMarking] = useState<string | null>(null)

  const { data, error, isLoading, mutate } = useSWR(
    isAdmin ? ['unmatched-replies', page, includeReviewed] : null,
    () => listUnmatchedReplies(page, includeReviewed),
  )

  // A member should never have reached this route — the nav omits it and the API
  // refuses them — but the page states the boundary itself rather than relying
  // on not being linked to.
  if (!isAdmin) {
    return (
      <DashboardLayout title="Unmatched replies">
        <div role="alert" className="rounded-lg border border-border bg-bg2 px-4 py-6 text-sm text-muted">
          This page is available to workspace admins.
        </div>
      </DashboardLayout>
    )
  }

  const rows: UnmatchedReply[] = data?.data?.items ?? []
  const loadError = data?.error ?? (error ? 'Could not load unmatched replies.' : null)

  const handleMark = async (id: string) => {
    setMarking(id)
    const { error: err } = await markUnmatchedReviewed(id)
    setMarking(null)
    if (err) { toast.error(err); return }
    toast.success('Marked reviewed')
    void mutate()
  }

  return (
    <DashboardLayout title="Unmatched replies">
      <PageHeader
        title="Unmatched replies"
        subtitle={`${data?.data?.pagination?.total ?? 0} awaiting review`}
        actions={
          <Button variant="ghost" onClick={() => { setIncludeReviewed((v) => !v); setPage(1) }}>
            {includeReviewed ? 'Hide reviewed' : 'Show reviewed'}
          </Button>
        }
      />

      <p className="mb-4 text-xs text-muted leading-relaxed">
        Mail that arrived at the reply address but could not be matched to a message we sent.
        Only messages whose sender is a lead in this workspace appear here; anything the system
        cannot place unambiguously is retained but not shown, so one workspace never sees
        another&rsquo;s correspondence.
      </p>

      {loadError && (
        <div role="alert" className="mb-4 rounded-lg bg-[rgba(239,68,68,0.08)] border border-[rgba(239,68,68,0.25)] px-3 py-2 text-sm text-danger">
          {loadError}
        </div>
      )}

      {isLoading ? (
        <p aria-live="polite" className="rounded-lg border border-border bg-bg2 px-4 py-6 text-sm text-muted">
          Loading unmatched replies…
        </p>
      ) : rows.length === 0 && !loadError ? (
        <EmptyState
          icon="📭"
          title="Nothing to review"
          description="Every inbound message that could be placed has been matched to a conversation."
        />
      ) : (
        <div className="overflow-x-auto rounded-card border border-border bg-bg2">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left">
                {['Received', 'From', 'Subject', 'Why unmatched', 'Status', ''].map((h) => (
                  <th key={h} className="px-4 py-3 text-xs font-bold uppercase tracking-wider text-muted">
                    {h}
                  </th>
                ))}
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
                    {row.reviewed ? (
                      <Badge
                        variant="success"
                        label={row.reviewedByName ? `Reviewed · ${row.reviewedByName}` : 'Reviewed'}
                      />
                    ) : (
                      <Badge variant="warning" label="Needs review" />
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {!row.reviewed && (
                      <Button
                        size="sm"
                        variant="secondary"
                        loading={marking === row.id}
                        onClick={() => void handleMark(row.id)}
                      >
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
    </DashboardLayout>
  )
}
