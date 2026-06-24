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
import { getCampaign, sendCampaign, updateCampaignStatus, addLeadToCampaign } from '@/lib/client/campaigns'
import { listLeads } from '@/lib/client/leads'
import { listEmails } from '@/lib/client/emails'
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
  const [addLeadModal, setAddLeadModal] = useState(false)
  const [leadSearch, setLeadSearch] = useState('')
  const [sending, setSending] = useState(false)
  const [addingLead, setAddingLead] = useState(false)

  const { data: campaignData, isLoading, mutate } = useSWR(`campaign-${id}`, () => getCampaign(id))
  const { data: emailsData } = useSWR(`campaign-emails-${id}`, () => listEmails(100))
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
        actions={<Button variant="ghost" size="sm" onClick={() => router.push('/campaigns')}>← Back</Button>}
      />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-6">
          <div className="bg-[#111118] border border-[rgba(255,255,255,0.07)] rounded-card p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-bold text-[#f0f0f8]">Campaign Info</h2>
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
                  <dt className="text-[11px] text-muted uppercase tracking-wider mb-0.5">{label}</dt>
                  <dd className="text-[#f0f0f8]">{val}</dd>
                </div>
              ))}
            </dl>
          </div>

          <div className="bg-[#111118] border border-[rgba(255,255,255,0.07)] rounded-card p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-bold text-[#f0f0f8]">Email Logs ({campaignEmails.length})</h2>
            </div>
            {campaignEmails.length === 0 ? (
              <p className="text-muted text-sm">No emails sent yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr>
                      {['To', 'Subject', 'Status', 'Sent'].map((h) => (
                        <th key={h} className="text-left text-[11px] uppercase tracking-wider text-muted py-2 pr-4">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {campaignEmails.slice(0, 20).map((e) => (
                      <tr key={e.id} className="border-t border-[rgba(255,255,255,0.05)]">
                        <td className="py-2.5 pr-4 text-accent font-mono text-xs">{e.to}</td>
                        <td className="py-2.5 pr-4 text-[#f0f0f8] truncate max-w-[180px]">{e.subject}</td>
                        <td className="py-2.5 pr-4">{emailStatusBadge(e.status)}</td>
                        <td className="py-2.5 text-muted text-xs font-mono">
                          {e.sentAt ? format(new Date(e.sentAt), 'MMM d, HH:mm') : '—'}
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
          <div className="bg-[#111118] border border-[rgba(255,255,255,0.07)] rounded-card p-5 space-y-3">
            <h3 className="text-xs font-bold text-muted uppercase tracking-wider">Actions</h3>
            {campaign.status === 'ACTIVE' && (
              <Button className="w-full" onClick={() => setConfirmSend(true)}>Send Campaign</Button>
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
            className="w-full px-3 py-2.5 rounded-lg text-sm bg-[#18181f] border border-[rgba(255,255,255,0.07)] text-[#f0f0f8] placeholder-muted outline-none focus:border-accent"
          />
          <div className="max-h-64 overflow-y-auto space-y-1">
            {(leadsData?.data?.items ?? []).map((lead) => (
              <button
                key={lead.id}
                onClick={() => void handleAddLead(lead.id)}
                disabled={addingLead}
                className="w-full flex items-center justify-between px-3 py-2.5 rounded-lg text-sm hover:bg-bg3 transition-colors text-left disabled:opacity-50"
              >
                <span className="text-[#f0f0f8] font-medium">{lead.firstName} {lead.lastName}</span>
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
