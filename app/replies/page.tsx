'use client'

import { LoadError } from '@/components/ui/LoadError'

import { useState } from 'react'
import { formatDistanceToNow } from 'date-fns'
import useSWR from 'swr'
import { DashboardLayout } from '@/components/layout/DashboardLayout'
import { useRouter } from 'next/navigation'
import { TabStrip } from '@/components/ui/TabStrip'
import { PageHeader } from '@/components/ui/PageHeader'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import { EmptyState } from '@/components/ui/EmptyState'
import { Pagination } from '@/components/ui/Pagination'
import { ActionMenu } from '@/components/ui/ActionMenu'
import { OneOffSendModal, usePreloadSendOptions } from '@/components/leads/OneOffSendModal'
import { LeadReplyPanel } from '@/components/leads/LeadReplyPanel'
import { UnmatchedRepliesPanel } from '@/components/replies/UnmatchedRepliesPanel'
import {
  listReplies,
  markHandled,
  reopenReply,
  setQualification,
  type Lead,
} from '@/lib/client/leads'
import { QUALIFICATION_META, type LeadQualification } from '@/lib/workflow/types'
import { useAuth } from '@/lib/context/auth-context'
import toast from 'react-hot-toast'
import { getMembers, MEMBERS_KEY } from '@/lib/client/workspace'
import { leadDisplayName } from '@/lib/names/leadName'
import { STATUS_POLLING } from '@/lib/client/polling'

type Tab = 'attention' | 'handled' | 'unmatched'

export default function RepliesPage() {
  const { isAdmin, user } = useAuth()
  const [ownerId, setOwnerId] = useState('')
  const [tab, setTab] = useState<Tab>(() => typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('tab') === 'unmatched' ? 'unmatched' : 'attention')
  const handled = tab === 'handled'
  // "Unmatched" is an admin-only tab; a member can never land on it, even by URL.
  const activeTab: Tab = tab === 'unmatched' && !isAdmin ? 'attention' : tab
  const { data: members } = useSWR(isAdmin ? MEMBERS_KEY : null, getMembers)

  // `/replies?tab=unmatched` — where the old admin page now redirects. Read once
  // on mount; useSearchParams would force a Suspense boundary on this page.
  const [page, setPage] = useState(1)
  const [openConversation, setOpenConversation] = useState<string | null>(null)
  const [replyModal, setReplyModal] = useState<{ open: boolean; lead: Lead | null }>({
    open: false,
    lead: null,
  })

  const { data, isLoading, error, mutate } = useSWR(
    user && activeTab !== 'unmatched' ? ['replies', user.id, page, ownerId, handled] : null,
    () => listReplies(page, isAdmin ? ownerId : '', handled),
    STATUS_POLLING,
  )

  const loadError = error || data?.error
  const items = data?.data?.items ?? []
  const pagination = data?.data?.pagination
  // The reply dialog opens with its senders and templates already loaded.
  usePreloadSendOptions(items)

  async function handleMarkHandled(lead: Lead) {
    const { error: err } = await markHandled(lead.id)
    if (err) { toast.error(err); return }
    // Deliberately narrow: nothing is sent, and qualification is untouched.
    toast.success('Marked as handled')
    void mutate()
  }

  async function handleReopen(lead: Lead) {
    const { error: err } = await reopenReply(lead.id)
    if (err) { toast.error(err); return }
    toast.success('Reopened — back in the queue')
    void mutate()
  }

  async function handleQualification(lead: Lead, value: LeadQualification) {
    const { error: err } = await setQualification(lead.id, value)
    if (err) { toast.error(err); return }
    toast.success(`Set to ${QUALIFICATION_META[value].label}`)
    void mutate()
  }

  return (
    <DashboardLayout title="Replies">
      <PageHeader title="Replies" />
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <TabStrip<Tab> label="Reply views" active={activeTab}
          tabs={[
            { id: 'attention', label: 'Needs attention' },
            { id: 'handled', label: 'Handled' },
            ...(isAdmin ? [{ id: 'unmatched' as Tab, label: 'Unmatched' }] : []),
          ]}
          onSelect={id => { setTab(id); setPage(1) }}
        />
      {isAdmin && activeTab !== 'unmatched' && (
        <label className="flex items-center gap-2 text-sm font-medium text-muted max-w-full flex-wrap">
          Responsible user
          <select className="max-w-full min-w-0 h-9 rounded-lg border border-border bg-bg2 px-2.5 text-sm normal-case tracking-normal text-ink"
            value={ownerId} onChange={(event) => { setOwnerId(event.target.value); setPage(1) }}>
            <option value="">All workspace users</option>
            {members?.data?.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
          </select>
        </label>
      )}
      </div>

      <div role="tabpanel" id={'tabpanel-' + activeTab} aria-labelledby={'tab-' + activeTab}>
      {activeTab === 'unmatched' ? <UnmatchedRepliesPanel /> : (<>
      {loadError && <LoadError subject="replies" retry={() => void mutate()} />}

      {!isLoading && !loadError && items.length === 0 ? (
        <EmptyState
          icon="check"
          title={handled ? 'No handled replies' : "You're all caught up"}
        />
      ) : (
        <div className="flex flex-col gap-3">
          {!isLoading && !loadError && <p className="text-sm text-muted">{pagination?.total ?? items.length} {handled ? 'handled' : 'awaiting review'} · Mark handled updates the inbox without sending an email.</p>}
          {isLoading
            ? Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="h-20 rounded-xl bg-bg2 animate-pulse" />
              ))
            : items.map((lead) => (
                <ReplyCard
                  key={lead.id}
                  lead={lead}
                  isAdmin={isAdmin}
                  conversationOpen={openConversation === lead.id}
                  onToggleConversation={() =>
                    setOpenConversation((prev) => (prev === lead.id ? null : lead.id))
                  }
                  onReply={() => setReplyModal({ open: true, lead })}
                  onMarkHandled={() => void handleMarkHandled(lead)}
                  onReopen={() => void handleReopen(lead)}
                  onQualify={(value) => void handleQualification(lead, value)}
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
      </>)}

      </div>

      {replyModal.lead && (
        <OneOffSendModal
          isOpen={replyModal.open}
          onClose={() => setReplyModal({ open: false, lead: null })}
          lead={replyModal.lead}
          ownerName={replyModal.lead.owner?.name}
          showConversation
          onSuccess={() => void mutate()}
        />
      )}
    </DashboardLayout>
  )
}

interface ReplyCardProps {
  lead: Lead
  isAdmin: boolean
  conversationOpen: boolean
  onToggleConversation: () => void
  onReply: () => void
  onMarkHandled: () => void
  onReopen: () => void
  onQualify: (value: LeadQualification) => void
}

function ReplyCard({
  lead,
  isAdmin,
  conversationOpen,
  onToggleConversation,
  onReply,
  onMarkHandled,
  onReopen,
  onQualify,
}: ReplyCardProps) {
  const router = useRouter()
  const repliedAgo = lead.repliedAt
    ? formatDistanceToNow(new Date(lead.repliedAt), { addSuffix: true })
    : null
  const qualification = (lead.qualification ?? 'NOT_ASSESSED') as LeadQualification
  const meta = QUALIFICATION_META[qualification] ?? QUALIFICATION_META.NOT_ASSESSED

  return (
    <div className="rounded-2xl border border-border bg-bg2 shadow-sm hover:border-border2 transition-colors overflow-hidden">
      <div className="flex flex-col xl:flex-row items-start xl:items-center gap-4 p-5">

        <div className="flex-1 min-w-0 max-w-full break-words">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-semibold text-ink">
              {leadDisplayName(lead)}
            </span>
            {/* Every lead in this list has replied, so a "Replied" badge on each
                row would say nothing. Only the assessment is worth showing. */}
            {qualification !== 'NOT_ASSESSED' && (
              <Badge
                variant={meta.tone === 'success' ? 'success' : meta.tone === 'danger' ? 'danger' : 'neutral'}
                label={meta.label}
              />
            )}
            {lead.replyHandled && <Badge variant="neutral" label="Handled" />}
            {repliedAgo && <span className="text-xs text-muted">{repliedAgo}</span>}
          </div>
          {isAdmin && <p className="text-xs text-muted mt-1">Owner: {lead.owner?.name ?? lead.ownerId}</p>}
          <p className="text-sm text-muted mt-0.5 truncate">
            {lead.company && lead.company + ' · '}<span>{lead.email}</span>
          </p>
        </div>

        <div className="grid grid-cols-2 gap-2 items-center w-full sm:flex sm:flex-wrap xl:w-auto xl:justify-end">
          <Button variant="secondary" className="text-accent" size="sm" onClick={onToggleConversation}>
            {conversationOpen ? 'Hide conversation' : 'Read reply'}
          </Button>

          {/* Replying keeps the original conversation in view above the composer. */}
          <Button variant="secondary" size="sm" onClick={onReply}>
            Reply
          </Button>

          <label className="sr-only" htmlFor={`qual-${lead.id}`}>
            Qualification for {leadDisplayName(lead)}
          </label>
          <select
            id={`qual-${lead.id}`}
            value={qualification}
            onChange={(e) => onQualify(e.target.value as LeadQualification)}
            className="min-w-0 rounded-lg bg-bg2 border border-border text-ink px-2 py-1.5 text-xs outline-none focus:border-accent min-h-[32px]"
          >
            <option value="NOT_ASSESSED">Not assessed</option>
            <option value="QUALIFIED">Qualified</option>
            <option value="NOT_QUALIFIED">Not qualified</option>
          </select>

          <ActionMenu
            label={`More actions for ${leadDisplayName(lead)}`}
            items={[
              lead.replyHandled
                ? { label: 'Reopen', onSelect: onReopen }
                : { label: 'Mark handled', onSelect: onMarkHandled },
              { label: 'Open lead', onSelect: () => router.push(`/leads/${lead.id}`) },
            ]}
          />
        </div>
      </div>

      {conversationOpen && (
        <div className="border-t border-border bg-bg px-4 py-4">
          <LeadReplyPanel leadId={lead.id} />
        </div>
      )}
    </div>
  )
}
