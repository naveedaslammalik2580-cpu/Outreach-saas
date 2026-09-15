'use client'
import { useBrands } from '@/lib/context/brand-context'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import useSWR from 'swr'
import { format } from 'date-fns'
import { DashboardLayout } from '@/components/layout/DashboardLayout'
import { Pagination } from '@/components/ui/Pagination'
import { PageHeader } from '@/components/ui/PageHeader'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Badge } from '@/components/ui/Badge'
import { Table, type Column } from '@/components/ui/Table'
import { Modal } from '@/components/ui/Modal'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { EmptyState } from '@/components/ui/EmptyState'
import {
  listCampaigns,
  createCampaign,
  updateCampaign,
  deleteCampaign,
  sendCampaign,
  updateCampaignStatus,
  type Campaign,
} from '@/lib/client/campaigns'
import toast from 'react-hot-toast'
import { listSenderAccounts } from '@/lib/client/senderAccounts'
import { listTemplates } from '@/lib/client/templates'

const statusBadge = (status: string) => {
  const map: Record<string, 'success' | 'warning' | 'info' | 'neutral' | 'danger'> = {
    ACTIVE: 'success', PAUSED: 'warning', DRAFT: 'info', COMPLETED: 'neutral', ARCHIVED: 'neutral',
  }
  return <Badge variant={map[status] ?? 'neutral'} label={status} />
}

const COLUMNS: Column<Record<string, unknown>>[] = [
  { key: 'name', header: 'Name' },
  { key: 'brand', header: 'Brand' },
  { key: 'status', header: 'Status' },
  { key: 'fromEmail', header: 'From' },
  { key: 'createdAt', header: 'Created' },
  { key: 'actions', header: '' },
]

interface NewCampaignForm {
  name: string; subject: string; body: string; fromEmail: string
  dailyLimit: string; followUpDays: string; senderAccountId: string; templateId: string
}

const emptyForm: NewCampaignForm = {
  name: '', subject: '', body: '', fromEmail: '', dailyLimit: '50', followUpDays: '3', senderAccountId: '', templateId: '',
}

function validateField(name: string, value: string): string {
  if (!value.trim()) return 'Required'
  if (name === 'fromEmail' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return 'Invalid email address'
  return ''
}

export default function CampaignsPage() {
  const { activeBrand, brands } = useBrands()
  const router = useRouter()
  const [page, setPage] = useState(1)
  const [modalOpen, setModalOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [form, setForm] = useState<NewCampaignForm>(emptyForm)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [confirmState, setConfirmState] = useState<{ open: boolean; id: string | null; loading: boolean }>({
    open: false, id: null, loading: false,
  })

  const { data, error, isLoading, mutate } = useSWR(['campaigns', page], () => listCampaigns(page))
  const { data: sendersData } = useSWR(modalOpen ? 'campaign-senders' : null, () => listSenderAccounts(1, 100))
  const { data: templatesData } = useSWR(modalOpen ? 'campaign-templates' : null, () => listTemplates(1, 100))
  const formBrandId = editingId ? data?.data?.items.find(c => c.id === editingId)?.brandId : activeBrand?.id
  const senderAccounts = (sendersData?.data?.items ?? []).filter(sender => sender.brandId === formBrandId)
  const templates = (templatesData?.data?.items ?? []).filter(template => template.brandId === formBrandId)

  const openCreate = () => {
    if (!activeBrand) { toast.error('Select an active brand before creating a campaign'); return }
    setEditingId(null); setForm(emptyForm); setFieldErrors({}); setModalOpen(true)
  }

  const openEdit = (campaign: Campaign) => {
    setEditingId(campaign.id)
    setForm({
      name: campaign.name, subject: campaign.subject, body: campaign.body, fromEmail: campaign.fromEmail,
      dailyLimit: String(campaign.dailyLimit ?? 50), followUpDays: String(campaign.followUpDays ?? 3),
      senderAccountId: campaign.senderAccountId ?? '', templateId: campaign.templateId ?? '',
    })
    setFieldErrors({}); setModalOpen(true)
  }

  const blurField = (name: string, value: string) => {
    const err = validateField(name, value)
    setFieldErrors((prev) =>
      err ? { ...prev, [name]: err } : Object.fromEntries(Object.entries(prev).filter(([k]) => k !== name)),
    )
  }

  const handleCreate = async () => {
    const newErrors: Record<string, string> = {}
    ;(['name', 'subject', 'body', 'fromEmail'] as const).forEach((f) => {
      const err = validateField(f, form[f])
      if (err) newErrors[f] = err
    })
    if (!form.senderAccountId) newErrors.senderAccountId = 'Required'
    if (Object.keys(newErrors).length > 0) {
      setFieldErrors(newErrors)
      toast.error('Please fix the errors below')
      return
    }

    setSaving(true)
    const payload = {
      name: form.name,
      subject: form.subject,
      body: form.body,
      fromEmail: form.fromEmail,
      dailyLimit: form.dailyLimit ? parseInt(form.dailyLimit) : undefined,
      followUpDays: form.followUpDays ? parseInt(form.followUpDays) : undefined,
      senderAccountId: form.senderAccountId,
      templateId: form.templateId || undefined,
    }
    const { error: err } = editingId
      ? await updateCampaign(editingId, payload)
      : await createCampaign(payload)
    setSaving(false)
    if (err) { toast.error(err); return }
    toast.success(editingId ? 'Campaign updated' : 'Campaign created')
    setModalOpen(false)
    setForm(emptyForm)
    setFieldErrors({})
    void mutate()
  }

  const handleSend = async (id: string) => {
    const { error: err } = await sendCampaign(id)
    if (err) { toast.error(err); return }
    toast.success('Campaign sent')
    void mutate()
  }

  const handleToggle = async (campaign: Campaign) => {
    const newStatus = campaign.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE'
    const { error: err } = await updateCampaignStatus(campaign.id, newStatus)
    if (err) { toast.error(err); return }
    toast.success(`Campaign ${newStatus === 'PAUSED' ? 'paused' : 'activated'}`)
    void mutate()
  }

  const handleConfirmDelete = async () => {
    if (!confirmState.id) return
    setConfirmState((s) => ({ ...s, loading: true }))
    const { error: err } = await deleteCampaign(confirmState.id)
    if (err) {
      toast.error(err)
      setConfirmState({ open: false, id: null, loading: false })
      return
    }
    toast.success('Campaign deleted')
    setConfirmState({ open: false, id: null, loading: false })
    void mutate()
  }

  const tableRows = (data?.data?.items ?? []).map((c) => ({
    id: c.id,
    brand: brands.find(b => b.id === c.brandId)?.name ?? c.brand?.name ?? 'Unknown brand',
    name: <span className="font-semibold text-ink">{c.name}</span>,
    status: statusBadge(c.status),
    fromEmail: <span className="text-muted font-mono text-xs">{c.fromEmail}</span>,
    createdAt: format(new Date(c.createdAt), 'MMM d, yyyy'),
    actions: (
      <div className="flex gap-2 justify-end" onClick={(e) => e.stopPropagation()}>
        {c.status === 'ACTIVE' && (
          <Button size="sm" onClick={() => void handleSend(c.id)}>Send</Button>
        )}
        <Button variant="ghost" size="sm" onClick={() => openEdit(c)}>Edit</Button>
        <Button variant="ghost" size="sm" onClick={() => void handleToggle(c)}>
          {c.status === 'ACTIVE' ? 'Pause' : 'Activate'}
        </Button>
        <Button
          variant="danger"
          size="sm"
          onClick={() => setConfirmState({ open: true, id: c.id, loading: false })}
        >
          Delete
        </Button>
      </div>
    ),
    _raw: c,
  })) as Record<string, unknown>[]

  const field = (k: keyof NewCampaignForm) => ({
    value: form[k],
    onChange: (v: string) => setForm((f) => ({ ...f, [k]: v })),
    onBlur: () => blurField(k, form[k]),
    error: fieldErrors[k],
  })

  return (
    <DashboardLayout title="Campaigns">
      <PageHeader
        title="Campaigns"
        subtitle={`${data?.data?.pagination?.total ?? 0} total`}
        actions={
          <Button onClick={openCreate}>
            + New Campaign
          </Button>
        }
      />

      {error && <p className="text-danger text-sm mb-4">Failed to load campaigns.</p>}

      {!isLoading && !error && tableRows.length === 0 ? (
        <EmptyState
          icon="📨"
          title="No campaigns yet"
          description="Create your first campaign to start reaching out to your leads."
          action={{ label: '+ New Campaign', onClick: openCreate }}
        />
      ) : (
        <Table
          columns={COLUMNS}
          data={tableRows}
          loading={isLoading}
          emptyMessage="No campaigns found."
          onRowClick={(row) => {
            const raw = row['_raw'] as Campaign
            router.push(`/campaigns/${raw.id}`)
          }}
        />
      )}

      {data?.data?.pagination && (
        <Pagination
          page={data.data.pagination.page}
          totalPages={data.data.pagination.totalPages}
          total={data.data.pagination.total}
          limit={data.data.pagination.limit}
          onChange={setPage}
        />
      )}

      <Modal
        isOpen={modalOpen}
        onClose={() => { setModalOpen(false); setFieldErrors({}) }}
        title={editingId ? 'Edit Campaign' : 'New Campaign'}
      >
        <div className="space-y-4">
          <Input label="Campaign Name" required {...field('name')} />
          <div className="flex flex-col gap-1.5">
            <label htmlFor="campaign-sender" className="text-xs font-medium text-muted uppercase tracking-wide">
              Sender Account <span className="text-danger">*</span>
            </label>
            <select
              id="campaign-sender"
              value={form.senderAccountId}
              onChange={(event) => {
                const account = senderAccounts.find((item) => item.id === event.target.value)
                setForm((current) => ({ ...current, senderAccountId: event.target.value, fromEmail: account?.email ?? '' }))
              }}
              aria-invalid={Boolean(fieldErrors.senderAccountId)}
              className="w-full px-3 py-2.5 rounded-lg text-sm bg-bg3 border border-border text-ink outline-none focus:border-accent"
            >
              <option value="">Select a sender account…</option>
              {senderAccounts.map((account) => <option key={account.id} value={account.id}>{account.name} &lt;{account.email}&gt;</option>)}
            </select>
            {fieldErrors.senderAccountId && <p role="alert" className="text-xs text-danger">{fieldErrors.senderAccountId}</p>}
            {senderAccounts.length === 0 && <p className="text-xs text-muted">Add a sender account before creating a campaign.</p>}
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="campaign-template" className="text-xs font-medium text-muted uppercase tracking-wide">Template</label>
            <select
              id="campaign-template"
              value={form.templateId}
              onChange={(event) => {
                const template = templates.find((item) => item.id === event.target.value)
                setForm((current) => ({
                  ...current,
                  templateId: event.target.value,
                  subject: template?.subject ?? current.subject,
                  body: template?.body ?? current.body,
                }))
              }}
              className="w-full px-3 py-2.5 rounded-lg text-sm bg-bg3 border border-border text-ink outline-none focus:border-accent"
            >
              <option value="">Custom message</option>
              {templates.map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}
            </select>
          </div>
          <Input label="Subject Line" required {...field('subject')} />
          <div className="flex flex-col gap-1.5">
            <label htmlFor="campaign-body" className="text-xs font-medium text-muted uppercase tracking-wide">
              Body <span className="text-danger">*</span>
            </label>
            <textarea
              id="campaign-body"
              value={form.body}
              onChange={(e) => setForm((f) => ({ ...f, body: e.target.value }))}
              onBlur={() => blurField('body', form.body)}
              rows={5}
              placeholder="Hi {firstName}, ..."
              className={`w-full px-3 py-2.5 rounded-lg text-sm bg-bg2 border text-ink placeholder-muted outline-none focus:border-accent resize-y ${fieldErrors.body ? 'border-danger' : 'border-border'}`}
            />
            {fieldErrors.body && <p className="text-xs text-danger">{fieldErrors.body}</p>}
          </div>
          <Input label="From Email" type="email" required disabled {...field('fromEmail')} />
          <div className="grid grid-cols-2 gap-3">
            <Input label="Daily Limit" type="number" min={1} max={1000} {...field('dailyLimit')} />
            <Input label="Follow-up Days" type="number" min={1} max={365} {...field('followUpDays')} />
          </div>
          <div className="flex gap-3 pt-2">
            <Button variant="ghost" disabled={saving} onClick={() => { setModalOpen(false); setFieldErrors({}) }} className="flex-1">
              Cancel
            </Button>
            <Button loading={saving} disabled={senderAccounts.length === 0} onClick={() => void handleCreate()} className="flex-1">
              {editingId ? 'Save Changes' : 'Create'}
            </Button>
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        isOpen={confirmState.open}
        onClose={() => setConfirmState({ open: false, id: null, loading: false })}
        onConfirm={() => void handleConfirmDelete()}
        loading={confirmState.loading}
        title="Delete campaign?"
        message="This will permanently delete the campaign and all its data including email logs. This cannot be undone."
        confirmLabel="Delete Campaign"
      />
    </DashboardLayout>
  )
}
