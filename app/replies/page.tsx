'use client'

import { clientFetch } from '@/lib/client/http'
import { useState } from 'react'
import { formatDistanceToNow } from 'date-fns'
import useSWR from 'swr'
import { DashboardLayout } from '@/components/layout/DashboardLayout'
import { PageHeader } from '@/components/ui/PageHeader'
import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { Pagination } from '@/components/ui/Pagination'
import { SendEmailModal } from '@/components/leads/SendEmailModal'
import { LeadReplyPanel } from '@/components/leads/LeadReplyPanel'
import { listReplies, markHandled, type Lead } from '@/lib/client/leads'
import { useAuth } from '@/lib/context/auth-context'
import toast from 'react-hot-toast'

export default function RepliesPage() {
  const { isAdmin } = useAuth()
  const [page, setPage] = useState(1)
  const [expandedReplyId, setExpandedReplyId] = useState<string | null>(null)
  const [sendModal, setSendModal] = useState<{ open: boolean; lead: Lead | null }>({ open: false, lead: null })

  const { data, isLoading, error, mutate } = useSWR(
    ['replies', page],
    () => listReplies(page),
  )

  const items = data?.data?.items ?? []
  const pagination = data?.data?.pagination

  async function handleMarkHandled(id: string) {
    const { error: err } = await markHandled(id)
    if (err) { toast.error(err); return }
    toast.success('Reply marked as handled')
    void mutate()
  }

  async function handleMarkQualified(lead: Lead) {
    // Mark replied first (idempotent) then we'd set stage = MEETING.
    // We do this via two calls: mark-replied (already done) + a PATCH to set stage.
    const res = await clientFetch(`/api/leads/${lead.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ stage: 'MEETING' }),
    })
    if (!res.ok) { toast.error('Failed to qualify lead'); return }
    toast.success(`${lead.firstName} ${lead.lastName} moved to Meeting`)
    void mutate()
  }

  return (
    <DashboardLayout title="Replies">
      <PageHeader
        title="Replies — Needs Attention"
        subtitle={`${pagination?.total ?? 0} unhandled ${pagination?.total === 1 ? 'reply' : 'replies'}`}
      />

      {error && <p className="text-danger text-sm mb-4">Failed to load replies.</p>}

      {!isLoading && !error && items.length === 0 ? (
        <EmptyState
          icon="✅"
          title="You're all caught up"
          description="No replies waiting for attention. New replies will appear here automatically."
        />
      ) : (
        <div className="flex flex-col gap-3">
          {isLoading
            ? Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="h-20 rounded-xl bg-[#18181f] animate-pulse" />
              ))
            : items.map((lead) => (
                <ReplyCard
                  key={lead.id}
                  lead={lead}
                  isAdmin={isAdmin}
                  replyExpanded={expandedReplyId === lead.id}
                  onToggleReply={() =>
                    setExpandedReplyId((prev) => (prev === lead.id ? null : lead.id))
                  }
                  onSendEmail={() => setSendModal({ open: true, lead })}
                  onMarkHandled={() => void handleMarkHandled(lead.id)}
                  onMarkQualified={() => void handleMarkQualified(lead)}
                />
              ))}
        </div>
      )}

      {pagination && pagination.totalPages > 1 && (
        <div className="mt-5">
          <Pagination
            page={pagination.page}
            totalPages={pagination.totalPages}
            total={pagination.total}
            limit={pagination.limit}
            onChange={setPage}
          />
        </div>
      )}

      {sendModal.lead && (
        <SendEmailModal
          isOpen={sendModal.open}
          onClose={() => setSendModal({ open: false, lead: null })}
          lead={sendModal.lead}
        />
      )}
    </DashboardLayout>
  )
}

interface ReplyCardProps {
  lead: Lead
  isAdmin: boolean
  replyExpanded: boolean
  onToggleReply: () => void
  onSendEmail: () => void
  onMarkHandled: () => void
  onMarkQualified: () => void
}

function ReplyCard({
  lead,
  isAdmin,
  replyExpanded,
  onToggleReply,
  onSendEmail,
  onMarkHandled,
  onMarkQualified,
}: ReplyCardProps) {
  const repliedAgo = lead.repliedAt
    ? formatDistanceToNow(new Date(lead.repliedAt), { addSuffix: true })
    : null

  return (
    <div className="rounded-xl border border-[rgba(16,185,129,0.25)] hover:border-[rgba(16,185,129,0.45)] transition-colors overflow-hidden">
      <div className="flex flex-col sm:flex-row items-start gap-4 p-4 bg-[#18181f]">
        {/* Green left accent */}
        <div className="w-1 self-stretch rounded-full bg-[#10b981] flex-shrink-0 mt-0.5" aria-hidden="true" />

        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-semibold text-[#f0f0f8]">
              {lead.firstName} {lead.lastName}
            </span>
            <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-[rgba(16,185,129,0.15)] text-[#10b981] border border-[rgba(16,185,129,0.3)] uppercase tracking-wide">
              Replied
            </span>
            {repliedAgo && (
              <span className="text-xs text-muted">{repliedAgo}</span>
            )}
          </div>
          <p className="text-sm text-muted mt-0.5 truncate">
            {lead.company} · <span className="font-mono text-accent">{lead.email}</span>
          </p>
        </div>

        <div className="flex gap-2 flex-shrink-0 flex-wrap justify-start sm:justify-end w-full sm:w-auto">
          {/* Admin-only: toggle the inline reply body panel */}
          {isAdmin && (
            <Button variant="secondary" size="sm" onClick={onToggleReply}>
              {replyExpanded ? 'Hide reply' : 'Read reply'}
            </Button>
          )}
          <Button variant="primary" size="sm" onClick={onSendEmail}>
            Send Email
          </Button>
          <Button variant="secondary" size="sm" onClick={onMarkQualified}>
            Qualify
          </Button>
          <Button variant="ghost" size="sm" onClick={onMarkHandled}>
            Mark Handled
          </Button>
        </div>
      </div>

      {/* Inline reply panel — only rendered for admins when expanded */}
      {isAdmin && replyExpanded && (
        <div className="border-t border-[rgba(16,185,129,0.15)] bg-[#0f0f16] px-4 py-4">
          <LeadReplyPanel leadId={lead.id} />
        </div>
      )}
    </div>
  )
}
