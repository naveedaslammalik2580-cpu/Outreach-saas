'use client'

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
  deleteCampaign,
  sendCampaign,
  updateCampaignStatus,
  type Campaign,
} from '@/lib/client/campaigns'
import toast from 'react-hot-toast'

const statusBadge = (status: string) => {
  const map: Record<string, 'success' | 'warning' | 'info' | 'neutral' | 'danger'> = {
    ACTIVE: 'success', PAUSED: 'warning', DRAFT: 'info', COMPLETED: 'neutral', ARCHIVED: 'neutral',
  }
  return <Badge variant={map[status] ?? 'neutral'} label={status} />
}

const COLUMNS: Column<Record<string, unknown>>[] = [
  { key: 'name', header: 'Name' },
  { key: 'status', header: 'Status' },
  { key: 'fromEmail', header: 'From' },
  { key: 'createdAt', header: 'Created' },
  { key: 'actions', header: '' },
]

interface NewCampaignForm {
  name: string; subject: string; body: string; fromEmail: string
  dailyLimit: string; followUpDays: string
}

const emptyForm: NewCampaignForm = {
  name: '', subject: '', body: '', fromEmail: '', dailyLimit: '', followUpDays: '',
}

function validateField(name: string, value: string): string {
  if (!value.trim()) return 'Required'
  if (name === 'fromEmail' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return 'Invalid email address'
  return ''
}

export default function CampaignsPage() {
  const router = useRouter()
  const [page, setPage] = useState(1)
  const [modalOpen, setModalOpen] = useState(false)
  const [form, setForm] = useState<NewCampaignForm>(emptyForm)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [confirmState, setConfirmState] = useState<{ open: boolean; id: string | null; loading: boolean }>({
    open: false, id: null, loading: false,
  })

  const { data, error, isLoading, mutate } = useSWR(['campaigns', page], () => listCampaigns(page))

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
    if (Object.keys(newErrors).length > 0) {
      setFieldErrors(newErrors)
      toast.error('Please fix the errors below')
      return
    }

    setSaving(true)
    const { error: err } = await createCampaign({
      name: form.name,
      subject: form.subject,
      body: form.body,
      fromEmail: form.fromEmail,
      dailyLimit: form.dailyLimit ? parseInt(form.dailyLimit) : undefined,
      followUpDays: form.followUpDays ? parseInt(form.followUpDays) : undefined,
    })
    setSaving(false)
    if (err) { toast.error(err); return }
    toast.success('Campaign created')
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
    name: <span className="font-semibold text-[#f0f0f8]">{c.name}</span>,
    status: statusBadge(c.status),
    fromEmail: <span className="text-muted font-mono text-xs">{c.fromEmail}</span>,
    createdAt: format(new Date(c.createdAt), 'MMM d, yyyy'),
    actions: (
      <div className="flex gap-2 justify-end" onClick={(e) => e.stopPropagation()}>
        {c.status === 'ACTIVE' && (
          <Button size="sm" onClick={() => void handleSend(c.id)}>Send</Button>
        )}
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
          <Button onClick={() => { setForm(emptyForm); setFieldErrors({}); setModalOpen(true) }}>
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
          action={{ label: '+ New Campaign', onClick: () => { setForm(emptyForm); setFieldErrors({}); setModalOpen(true) } }}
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
        title="New Campaign"
      >
        <div className="space-y-4">
          <Input label="Campaign Name" required {...field('name')} />
          <Input label="Subject Line" required {...field('subject')} />
          <div className="flex flex-col gap-1.5">
            <label className="text-[11px] font-bold text-muted uppercase tracking-wider">
              Body <span className="text-danger">*</span>
            </label>
            <textarea
              value={form.body}
              onChange={(e) => setForm((f) => ({ ...f, body: e.target.value }))}
              onBlur={() => blurField('body', form.body)}
              rows={5}
              placeholder="Hi {firstName}, ..."
              className={`w-full px-3 py-2.5 rounded-lg text-sm bg-[#18181f] border text-[#f0f0f8] placeholder-muted outline-none focus:border-accent resize-y ${fieldErrors.body ? 'border-danger' : 'border-[rgba(255,255,255,0.07)]'}`}
            />
            {fieldErrors.body && <p className="text-xs text-danger">{fieldErrors.body}</p>}
          </div>
          <Input label="From Email" type="email" required {...field('fromEmail')} />
          <div className="grid grid-cols-2 gap-3">
            <Input label="Daily Limit" type="number" {...field('dailyLimit')} />
            <Input label="Follow-up Days" type="number" {...field('followUpDays')} />
          </div>
          <div className="flex gap-3 pt-2">
            <Button variant="ghost" onClick={() => { setModalOpen(false); setFieldErrors({}) }} className="flex-1">
              Cancel
            </Button>
            <Button loading={saving} onClick={() => void handleCreate()} className="flex-1">
              Create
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
