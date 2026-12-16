'use client'

import { useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import useSWR from 'swr'
import { format } from 'date-fns'
import { DashboardLayout } from '@/components/layout/DashboardLayout'
import { PageHeader } from '@/components/ui/PageHeader'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import { Modal } from '@/components/ui/Modal'
import { Spinner } from '@/components/ui/Spinner'
import {
  getCampaign,
  sendCampaign,
  updateCampaignStatus,
  addLeadToCampaign,
  approveCampaign,
} from '@/lib/client/campaigns'
import { listLeads } from '@/lib/client/leads'
import { listEmails } from '@/lib/client/emails'
import { leadDisplayName } from '@/lib/names/leadName'
import toast from 'react-hot-toast'

const statusBadge = (status: string) => {
  const map: Record<string, 'success' | 'warning' | 'info' | 'neutral' | 'danger'> = {
    ACTIVE: 'success', PAUSED: 'warning', DRAFT: 'info', COMPLETED: 'neutral', ARCHIVED: 'neutral',
  }
  return <Badge variant={map[status] ?? 'neutral'} label={status} />
}

const emailStatusBadge = (status: string) => {
  const map: Record<string, 'info' | 'warning' | 'success' | 'danger' | 'neutral'> = {
    SENT: 'info', DELIVERED: 'success', OPENED: 'success', REPLIED: 'success',
    BOUNCED: 'danger', FAILED: 'danger', PENDING: 'neutral',
  }
  return <Badge variant={map[status] ?? 'neutral'} label={status} />
}

export default function CampaignDetailPage() {
  const { id } = useParams<{ id: string }>()
  const router = useRouter()
  const [confirmSend, setConfirmSend] = useState(false)
  const [reviewOpen, setReviewOpen] = useState(false)
  const [approving, setApproving] = useState(false)
  const [addLeadModal, setAddLeadModal] = useState(false)
  const [leadSearch, setLeadSearch] = useState('')
  const [sending, setSending] = useState(false)
  const [addingLead, setAddingLead] = useState(false)

  const { data: campaignData, isLoading, mutate } = useSWR(`campaign-${id}`, () => getCampaign(id))
  // Filtered by the server. This used to fetch the newest 100 emails across the
  // workspace and keep the ones for this campaign, so older campaigns showed an
  // incomplete — often empty — history.
  const { data: emailsData } = useSWR(`campaign-emails-${id}`, () => listEmails(100, undefined, undefined, id))
  const { data: leadsData } = useSWR(addLeadModal ? ['leads-search', leadSearch] : null, () => listLeads({ search: leadSearch }))

  const campaign = campaignData?.data
  const campaignEmails = (emailsData?.data?.items ?? []).filter((e) => e.campaignId === id)

  const handleSend = async () => {
    setSending(true)
    const { data: result, error } = await sendCampaign(id)
    setSending(false)
    setConfirmSend(false)
    if (error) { toast.error(error); return }
    if (result) toast.success(`Sent: ${result.sent}, Failed: ${result.failed}, Skipped: ${result.skipped}`)
    void mutate()
  }

  /**
   * Records approval of this campaign's content.
   *
   * Deliberately separate from sending: approving never dispatches anything.
   * The backend refuses to send an unapproved campaign, or one edited since
   * approval, so this is a real gate rather than a button state.
   */
  const handleApprove = async () => {
    setApproving(true)
    const { error } = await approveCampaign(id)
    setApproving(false)
    if (error) {
      toast.error(error)
      return
    }
    setReviewOpen(false)
    toast.success('Campaign approved. It can now be sent.')
    void mutate()
  }

  const handleStatusToggle = async (newStatus: string) => {
    const { error } = await updateCampaignStatus(id, newStatus)
    if (error) { toast.error(error); return }
    toast.success(`Campaign ${newStatus.toLowerCase()}`)
    void mutate()
  }

  const handleAddLead = async (leadId: string) => {
    setAddingLead(true)
    const { error } = await addLeadToCampaign(id, leadId)
    setAddingLead(false)
    if (error) { toast.error(error); return }
    toast.success('Lead added to campaign')
    setAddLeadModal(false)
  }

  if (isLoading) {
    return (
      <DashboardLayout title="Campaign">
        <div className="flex items-center justify-center py-20">
          <Spinner size="lg" className="text-accent" />
        </div>
      </DashboardLayout>
    )
  }

  if (!campaign) {
    return (
      <DashboardLayout title="Campaign">
        <div className="text-center py-20 text-muted">Campaign not found.</div>
      </DashboardLayout>
    )
  }

  return (
    <DashboardLayout title={campaign.name}>
      <PageHeader
        title={campaign.name}
        actions={<Button variant="ghost" size="sm" onClick={() => router.push('/outreach?tab=campaigns')}>← Back</Button>}
      />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-6">
          <div className="bg-bg2 border border-border rounded-card p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-semibold text-ink">Campaign Info</h2>
              {statusBadge(campaign.status)}
            </div>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm">
              {[
                ['Subject', campaign.subject],
                ['From', <span key="from" className="text-accent font-mono text-xs">{campaign.fromEmail}</span>],
                ['Daily Limit', campaign.dailyLimit ?? '—'],
                ['Follow-up Days', campaign.followUpDays ?? '—'],
                ['Created', format(new Date(campaign.createdAt), 'MMM d, yyyy')],
              ].map(([label, val]) => (
                <div key={String(label)}>
                  <dt className="text-xs text-muted uppercase tracking-wide mb-0.5">{label}</dt>
                  <dd className="text-ink">{val}</dd>
                </div>
              ))}
            </dl>
          </div>

          <div className="bg-bg2 border border-border rounded-card p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-semibold text-ink">Email Logs ({campaignEmails.length})</h2>
            </div>
            {campaignEmails.length === 0 ? (
              <p className="text-muted text-sm">No emails sent yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr>
                      {['To', 'Subject', 'Status', 'Sent'].map((h) => (
                        <th key={h} className="text-left text-xs font-medium uppercase tracking-wide text-muted py-2 pr-4">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {campaignEmails.slice(0, 20).map((e) => (
                      <tr key={e.id} className="border-t border-border">
                        <td className="py-2.5 pr-4 text-accent font-mono text-xs">{e.to}</td>
                        <td className="py-2.5 pr-4 text-ink truncate max-w-[180px]">{e.subject}</td>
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
          <div className="bg-bg2 border border-border rounded-card p-5 space-y-3">
            <h3 className="text-xs font-medium text-muted uppercase tracking-wide">Actions</h3>

            {/* Approval is shown before sending, because it gates it. */}
            {campaign.approvedAt && !campaign.needsReapproval ? (
              <p className="text-xs text-success flex items-center gap-1.5" role="status">
                <span aria-hidden="true">✓</span>
                Approved {format(new Date(campaign.approvedAt), 'MMM d, HH:mm')}
              </p>
            ) : (
              <div
                className="rounded-lg px-3 py-2 text-xs"
                style={{
                  background: 'rgba(245,158,11,0.1)',
                  border: '1px solid rgba(245,158,11,0.25)',
                  color: 'rgb(var(--color-warning))',
                }}
                role="status"
              >
                {campaign.needsReapproval
                  ? 'Edited after approval — review and approve again before sending.'
                  : 'Not approved yet. Review the content before this campaign can send.'}
              </div>
            )}

            <Button
              variant={campaign.approvedAt && !campaign.needsReapproval ? 'ghost' : 'primary'}
              className="w-full"
              onClick={() => setReviewOpen(true)}
            >
              Review &amp; approve
            </Button>

            {campaign.status === 'ACTIVE' && (
              <Button
                className="w-full"
                onClick={() => setConfirmSend(true)}
                disabled={!campaign.approvedAt || Boolean(campaign.needsReapproval)}
              >
                Send Campaign
              </Button>
            )}
            {campaign.status === 'PAUSED' && (
              <Button className="w-full" onClick={() => void handleStatusToggle('ACTIVE')}>Activate</Button>
            )}
            {campaign.status === 'ACTIVE' && (
              <Button variant="ghost" className="w-full" onClick={() => void handleStatusToggle('PAUSED')}>Pause</Button>
            )}
            {(campaign.status === 'ACTIVE' || campaign.status === 'PAUSED') && (
              <Button variant="secondary" className="w-full" onClick={() => void handleStatusToggle('COMPLETED')}>Complete</Button>
            )}
            <Button variant="ghost" className="w-full" onClick={() => setAddLeadModal(true)}>+ Add Lead</Button>
          </div>
        </div>
      </div>

      {/*
        Review and approve. Opening this dialog sends nothing — approval and
        dispatch are separate actions, and the backend enforces that too.
      */}
      <Modal
        isOpen={reviewOpen}
        onClose={() => setReviewOpen(false)}
        title="Review and approve campaign"
        size="lg"
      >
        <div className="space-y-4">
          <p className="text-sm text-muted">
            Check what will be sent, to whom, and from which account. Approving
            records your review; it does not send anything.
          </p>

          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
            <div>
              <dt className="text-xs text-muted uppercase tracking-wider">Recipients</dt>
              <dd className="text-ink">
                {campaign.status === 'ACTIVE' ? 'Pending leads in this campaign' : 'Pending leads'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted uppercase tracking-wider">Sends from</dt>
              <dd className="text-ink">{campaign.fromEmail || 'No sender assigned'}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted uppercase tracking-wider">Daily limit</dt>
              <dd className="text-ink">{campaign.dailyLimit ?? '—'} per day</dd>
            </div>
            <div>
              <dt className="text-xs text-muted uppercase tracking-wider">Follow-up delay</dt>
              <dd className="text-ink">{campaign.followUpDays ?? '—'} days</dd>
            </div>
          </dl>

          <div>
            <p className="text-xs text-muted uppercase tracking-wider mb-1">Subject</p>
            <p className="text-sm text-ink">{campaign.subject}</p>
          </div>

          <div>
            <p className="text-xs text-muted uppercase tracking-wider mb-1">Body</p>
            <pre className="text-sm text-ink whitespace-pre-wrap font-sans max-h-56 overflow-y-auto rounded-lg bg-bg3 p-3">
              {campaign.body}
            </pre>
          </div>

          {campaign.blockedReason && (
            <p className="text-xs text-danger" role="alert">
              {campaign.blockedReason}
            </p>
          )}

          <div className="flex gap-3">
            <Button variant="ghost" onClick={() => setReviewOpen(false)} className="flex-1">
              Cancel
            </Button>
            <Button loading={approving} onClick={() => void handleApprove()} className="flex-1">
              Approve campaign
            </Button>
          </div>
        </div>
      </Modal>

      <Modal isOpen={confirmSend} onClose={() => setConfirmSend(false)} title="Send Campaign" size="sm">
        <p className="text-sm text-muted mb-6">
          This will dispatch emails to all pending leads in this campaign (up to the daily limit).
        </p>
        <div className="flex gap-3">
          <Button variant="ghost" onClick={() => setConfirmSend(false)} className="flex-1">Cancel</Button>
          <Button loading={sending} onClick={() => void handleSend()} className="flex-1">Send Now</Button>
        </div>
      </Modal>

      <Modal isOpen={addLeadModal} onClose={() => setAddLeadModal(false)} title="Add Lead to Campaign">
        <div className="space-y-3">
          <input
            placeholder="Search leads…"
            value={leadSearch}
            onChange={(e) => setLeadSearch(e.target.value)}
            className="w-full px-3 py-2.5 rounded-lg text-sm bg-bg2 border border-border text-ink placeholder-muted outline-none focus:border-accent"
          />
          <div className="max-h-64 overflow-y-auto space-y-1">
            {(leadsData?.data?.items ?? []).map((lead) => (
              <button
                key={lead.id}
                onClick={() => void handleAddLead(lead.id)}
                disabled={addingLead}
                className="w-full flex items-center justify-between px-3 py-2.5 rounded-lg text-sm hover:bg-bg3 transition-colors text-left disabled:opacity-50"
              >
                <span className="text-ink font-medium">{leadDisplayName(lead)}</span>
                <span className="text-muted font-mono text-xs">{lead.email}</span>
              </button>
            ))}
            {leadsData?.data?.items?.length === 0 && (
              <p className="text-muted text-sm text-center py-4">No leads found.</p>
            )}
          </div>
        </div>
      </Modal>
    </DashboardLayout>
  )
}
