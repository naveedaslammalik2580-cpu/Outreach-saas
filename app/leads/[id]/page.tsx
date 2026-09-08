'use client'

import { useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import useSWR from 'swr'
import { format } from 'date-fns'
import { DashboardLayout } from '@/components/layout/DashboardLayout'
import { PageHeader } from '@/components/ui/PageHeader'
import { BackLink } from '@/components/ui/BackLink'
import { ActionMenu } from '@/components/ui/ActionMenu'
import { AddToBatchModal } from '@/components/leads/AddToBatchModal'
import { OneOffSendModal } from '@/components/leads/OneOffSendModal'
import { RecordExternalReplyModal } from '@/components/leads/RecordExternalReplyModal'
import type { Route } from 'next'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import { Modal } from '@/components/ui/Modal'
import { Spinner } from '@/components/ui/Spinner'
import { getLead, updateLead, unsubscribeLead } from '@/lib/client/leads'
import { listEmails } from '@/lib/client/emails'
import { LeadReplyPanel } from '@/components/leads/LeadReplyPanel'
import { useAuth } from '@/lib/context/auth-context'
import toast from 'react-hot-toast'

const STAGES = ['NEW', 'CONTACTED', 'REPLIED', 'MEETING', 'CLOSED']

const stageBadge = (stage: string) => {
  const map: Record<string, 'info' | 'warning' | 'success' | 'danger' | 'neutral'> = {
    NEW: 'info', CONTACTED: 'warning', REPLIED: 'success', MEETING: 'success', CLOSED: 'neutral',
  }
  return <Badge variant={map[stage] ?? 'neutral'} label={stage} />
}

const emailStatusBadge = (status: string) => {
  const map: Record<string, 'info' | 'warning' | 'success' | 'danger' | 'neutral'> = {
    SENT: 'info', DELIVERED: 'success', OPENED: 'success', REPLIED: 'success',
    BOUNCED: 'danger', FAILED: 'danger', PENDING: 'neutral',
  }
  return <Badge variant={map[status] ?? 'neutral'} label={status} />
}

export default function LeadDetailPage() {
  const { id } = useParams<{ id: string }>()
  const router = useRouter()
  const { isAdmin } = useAuth()
  const [confirmUnsubscribe, setConfirmUnsubscribe] = useState(false)
  const [batchOpen, setBatchOpen] = useState(false)
  const [sendOpen, setSendOpen] = useState(false)
  const [externalOpen, setExternalOpen] = useState(false)
  const [updatingStage, setUpdatingStage] = useState(false)
  const [unsubscribing, setUnsubscribing] = useState(false)

  const { data: leadData, isLoading, mutate } = useSWR(
    `lead-${id}`,
    () => getLead(id),
  )

  const { data: emailsData } = useSWR(
    `lead-emails-${id}`,
    () => listEmails(50, id),
  )

  const lead = leadData?.data
  const emails = emailsData?.data?.items ?? []

  const handleStageChange = async (stage: string) => {
    setUpdatingStage(true)
    const { error } = await updateLead(id, { stage })
    setUpdatingStage(false)
    if (error) { toast.error(error); return }
    toast.success('Stage updated')
    void mutate()
  }

  const handleUnsubscribe = async () => {
    setUnsubscribing(true)
    const { error } = await unsubscribeLead(id)
    setUnsubscribing(false)
    setConfirmUnsubscribe(false)
    if (error) { toast.error(error); return }
    toast.success('Lead unsubscribed')
    void mutate()
  }

  if (isLoading) {
    return (
      <DashboardLayout title="Leads">
        <div className="flex items-center justify-center py-20">
          <Spinner size="lg" className="text-accent" />
        </div>
      </DashboardLayout>
    )
  }

  if (!lead) {
    return (
      <DashboardLayout title="Leads">
      <BackLink href="/leads" label="Back to leads" />
        <div className="text-center py-20 text-muted">Lead not found.</div>
      </DashboardLayout>
    )
  }

  return (
    <DashboardLayout title="Leads">
      <BackLink href="/leads" label="Back to leads" />
      <PageHeader
        title={`${lead.firstName} ${lead.lastName}`}
        subtitle={lead.company}
        actions={
          <div className="flex items-center gap-2">
            {/* Automation first: enrol the lead, or jump to where it is running. */}
            {lead.activeBatchId ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => router.push(`/batches/${lead.activeBatchId}` as Route)}
              >
                View batch
              </Button>
            ) : (
              <Button
                variant="primary"
                size="sm"
                disabled={lead.unsubscribed}
                onClick={() => setBatchOpen(true)}
              >
                Add to batch
              </Button>
            )}
            <ActionMenu
              label={`More actions for ${lead.firstName} ${lead.lastName}`}
              items={[
                {
                  label: 'Send one-off email',
                  onSelect: () => setSendOpen(true),
                  disabled: lead.unsubscribed,
                  hint: lead.unsubscribed ? 'This lead has unsubscribed' : undefined,
                },
                { label: 'Record external reply', onSelect: () => setExternalOpen(true) },
              ]}
            />
          </div>
        }
      />

      {lead && (
        <AddToBatchModal
          isOpen={batchOpen}
          onClose={() => setBatchOpen(false)}
          leadIds={[lead.id]}
          ownerId={lead.ownerId}
          onDone={(id) => { void mutate(); router.push(`/batches/${id}` as Route) }}
        />
      )}
      {lead && (
        <OneOffSendModal
          isOpen={sendOpen}
          onClose={() => setSendOpen(false)}
          lead={lead}
          onSuccess={() => void mutate()}
        />
      )}
      {lead && (
        <RecordExternalReplyModal
          isOpen={externalOpen}
          onClose={() => setExternalOpen(false)}
          lead={lead}
          onSuccess={() => void mutate()}
        />
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-6">
          <div className="bg-[#111118] border border-[rgba(255,255,255,0.07)] rounded-card p-6">
            <h2 className="text-sm font-bold text-[#f0f0f8] mb-4">Lead Info</h2>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm">
              {[
                ['Email', <span key="e" className="text-accent font-mono text-xs">{lead.email}</span>],
                ['Company', lead.company],
                ['Phone', lead.phone ?? '—'],
                ['LinkedIn', lead.linkedinUrl ? (
                  <a key="li" href={lead.linkedinUrl} target="_blank" rel="noopener noreferrer" className="text-accent text-xs">View</a>
                ) : '—'],
                ['Country', lead.country ?? '—'],
                ['Subscribers', lead.subscribers != null ? lead.subscribers.toLocaleString() : '—'],
                ['Channel URL', lead.channelUrl ? (
                  <a key="ch" href={lead.channelUrl} target="_blank" rel="noopener noreferrer" className="text-accent text-xs">View</a>
                ) : '—'],
                ['Stage', stageBadge(lead.stage)],
                ['Status', lead.unsubscribed ? <Badge key="us" variant="danger" label="Unsubscribed" /> : <Badge key="ac" variant="success" label="Active" />],
                ['Added', format(new Date(lead.createdAt), 'MMM d, yyyy')],
              ].map(([label, val]) => (
                <div key={String(label)}>
                  <dt className="text-[11px] text-muted uppercase tracking-wider mb-0.5">{label}</dt>
                  <dd className="text-[#f0f0f8]">{val}</dd>
                </div>
              ))}
            </dl>
            {lead.notes && (
              <div className="mt-4 pt-4 border-t border-[rgba(255,255,255,0.07)]">
                <p className="text-[11px] text-muted uppercase tracking-wider mb-1">Notes</p>
                <p className="text-sm text-[#f0f0f8]">{lead.notes}</p>
              </div>
            )}
          </div>

          {/* Admin-only reply content panel — only rendered + fetched for admins */}
          {isAdmin && <LeadReplyPanel leadId={id} />}

          <div className="bg-[#111118] border border-[rgba(255,255,255,0.07)] rounded-card p-6">
            <h2 className="text-sm font-bold text-[#f0f0f8] mb-4">Email History ({emails.length})</h2>
            {emails.length === 0 ? (
              <p className="text-muted text-sm">No emails sent to this lead.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr>
                      {['Subject', 'Status', 'Sent At'].map((h) => (
                        <th key={h} className="text-left text-[11px] uppercase tracking-wider text-muted py-2 pr-4">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {emails.map((e) => (
                      <tr key={e.id} className="border-t border-[rgba(255,255,255,0.05)]">
                        <td className="py-2.5 pr-4 text-[#f0f0f8] truncate max-w-[260px]">{e.subject}</td>
                        <td className="py-2.5 pr-4">{emailStatusBadge(e.status)}</td>
                        <td className="py-2.5 text-muted text-xs font-mono">
                          {format(new Date(e.createdAt), 'MMM d, HH:mm')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        <div className="space-y-4">
          <div className="bg-[#111118] border border-[rgba(255,255,255,0.07)] rounded-card p-5">
            <h3 className="text-xs font-bold text-muted uppercase tracking-wider mb-3">Update Stage</h3>
            <select
              value={lead.stage}
              onChange={(e) => void handleStageChange(e.target.value)}
              disabled={updatingStage || lead.unsubscribed}
              className="w-full px-3 py-2.5 rounded-lg text-sm bg-bg3 border border-[rgba(255,255,255,0.07)] text-[#f0f0f8] outline-none focus:border-accent disabled:opacity-50"
            >
              {STAGES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>

          {!lead.unsubscribed && (
            <div className="bg-[#111118] border border-[rgba(255,255,255,0.07)] rounded-card p-5">
              <h3 className="text-xs font-bold text-muted uppercase tracking-wider mb-3">Actions</h3>
              <Button
                variant="danger"
                size="sm"
                className="w-full"
                onClick={() => setConfirmUnsubscribe(true)}
              >
                Unsubscribe Lead
              </Button>
            </div>
          )}
        </div>
      </div>

      <Modal isOpen={confirmUnsubscribe} onClose={() => setConfirmUnsubscribe(false)} title="Confirm Unsubscribe" size="sm">
        <p className="text-sm text-muted mb-6">
          This will mark <strong className="text-[#f0f0f8]">{lead.email}</strong> as unsubscribed. No more emails will be sent to this lead.
        </p>
        <div className="flex gap-3">
          <Button variant="ghost" onClick={() => setConfirmUnsubscribe(false)} className="flex-1">Cancel</Button>
          <Button variant="danger" loading={unsubscribing} onClick={() => void handleUnsubscribe()} className="flex-1">
            Confirm
          </Button>
        </div>
      </Modal>
    </DashboardLayout>
  )
}
