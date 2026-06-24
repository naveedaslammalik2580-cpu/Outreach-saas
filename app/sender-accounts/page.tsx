'use client'

import { useState } from 'react'
import useSWR from 'swr'
import { DashboardLayout } from '@/components/layout/DashboardLayout'
import { PageHeader } from '@/components/ui/PageHeader'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Badge } from '@/components/ui/Badge'
import { Table, type Column } from '@/components/ui/Table'
import { Pagination } from '@/components/ui/Pagination'
import { Modal } from '@/components/ui/Modal'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { EmptyState } from '@/components/ui/EmptyState'
import {
  listSenderAccounts,
  createSenderAccount,
  deleteSenderAccount,
  verifySenderAccount,
} from '@/lib/client/senderAccounts'
import { useAuth } from '@/lib/context/auth-context'
import toast from 'react-hot-toast'

const warmupBadge = (status: string) => {
  const map: Record<string, 'success' | 'warning' | 'info' | 'neutral'> = {
    WARM: 'success', WARMING: 'warning', COLD: 'neutral',
  }
  return <Badge variant={map[status] ?? 'neutral'} label={status} />
}

const COLUMNS: Column<Record<string, unknown>>[] = [
  { key: 'email', header: 'Email' },
  { key: 'name', header: 'Name' },
  { key: 'warmup', header: 'Warmup' },
  { key: 'progress', header: 'Daily Usage' },
  { key: 'status', header: 'Status' },
  { key: 'actions', header: '' },
]

interface AccountForm {
  email: string
  name: string
  dailyLimit: string
}

const emptyForm: AccountForm = { email: '', name: '', dailyLimit: '50' }

function validateField(name: string, value: string): string {
  if (!value.trim()) return 'Required'
  if (name === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return 'Invalid email address'
  return ''
}

export default function SenderAccountsPage() {
  const { isAdmin } = useAuth()
  const [page, setPage] = useState(1)
  const [modalOpen, setModalOpen] = useState(false)
  const [form, setForm] = useState<AccountForm>(emptyForm)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [verifying, setVerifying] = useState<string | null>(null)
  const [confirmState, setConfirmState] = useState<{ open: boolean; id: string | null; loading: boolean }>({
    open: false, id: null, loading: false,
  })

  const { data, error, isLoading, mutate } = useSWR(
    ['sender-accounts', page],
    () => listSenderAccounts(page),
  )

  const blurField = (name: string, value: string) => {
    const err = validateField(name, value)
    setFieldErrors((prev) =>
      err ? { ...prev, [name]: err } : Object.fromEntries(Object.entries(prev).filter(([k]) => k !== name)),
    )
  }

  const handleCreate = async () => {
    const newErrors: Record<string, string> = {}
    ;(['email', 'name'] as const).forEach((f) => {
      const err = validateField(f, form[f])
      if (err) newErrors[f] = err
    })
    if (Object.keys(newErrors).length > 0) {
      setFieldErrors(newErrors)
      toast.error('Please fix the errors below')
      return
    }

    setSaving(true)
    const { error: err } = await createSenderAccount({
      email: form.email,
      name: form.name,
      dailyLimit: form.dailyLimit ? parseInt(form.dailyLimit) : undefined,
    })
    setSaving(false)
    if (err) { toast.error(err); return }
    toast.success(`Sender account "${form.name}" added`)
    setModalOpen(false)
    setForm(emptyForm)
    setFieldErrors({})
    void mutate()
  }

  const handleVerify = async (id: string) => {
    setVerifying(id)
    const { data: result, error: err } = await verifySenderAccount(id)
    setVerifying(null)
    if (err) { toast.error(err); return }
    if (result?.ok) toast.success(result.message ?? 'API providers are configured')
    else toast.error(result?.message ?? 'API providers not configured')
  }

  const handleConfirmDelete = async () => {
    if (!confirmState.id) return
    setConfirmState((s) => ({ ...s, loading: true }))
    const { error: err } = await deleteSenderAccount(confirmState.id)
    if (err) {
      toast.error(err)
      setConfirmState({ open: false, id: null, loading: false })
      return
    }
    toast.success('Sender account removed')
    setConfirmState({ open: false, id: null, loading: false })
    void mutate()
  }

  const tableRows = (data?.data?.items ?? []).map((a) => {
    const pct = a.dailyLimit > 0 ? Math.min(100, (a.dailySent / a.dailyLimit) * 100) : 0
    return {
      id: a.id,
      email: <span className="text-accent font-mono text-xs">{a.email}</span>,
      name: <span className="font-semibold text-[#f0f0f8]">{a.name}</span>,
      warmup: warmupBadge(a.warmupStatus),
      progress: (
        <div className="min-w-[120px]">
          <div className="flex justify-between text-[11px] mb-1">
            <span className="text-muted">{a.dailySent}/{a.dailyLimit}</span>
            <span className="text-muted">{pct.toFixed(0)}%</span>
          </div>
          <div className="h-1.5 bg-bg3 rounded-full overflow-hidden">
            <div
              className="h-full rounded-full transition-all"
              style={{ width: `${pct}%`, backgroundColor: pct >= 90 ? '#ef4444' : '#4f8ef7' }}
            />
          </div>
        </div>
      ),
      status: <Badge variant={a.isActive ? 'success' : 'neutral'} label={a.isActive ? 'Active' : 'Inactive'} />,
      actions: isAdmin ? (
        <div className="flex gap-2 justify-end" onClick={(e) => e.stopPropagation()}>
          <Button
            variant="ghost"
            size="sm"
            loading={verifying === a.id}
            onClick={() => void handleVerify(a.id)}
          >
            Check API
          </Button>
          <Button
            variant="danger"
            size="sm"
            onClick={() => setConfirmState({ open: true, id: a.id, loading: false })}
          >
            Delete
          </Button>
        </div>
      ) : null,
      _raw: a,
    }
  }) as Record<string, unknown>[]

  const field = (k: keyof AccountForm) => ({
    value: form[k],
    onChange: (v: string) => setForm((f) => ({ ...f, [k]: v })),
    onBlur: () => blurField(k, form[k]),
    error: fieldErrors[k],
  })

  return (
    <DashboardLayout title="Sender Accounts">
      <PageHeader
        title="Sender Accounts"
        subtitle={`${data?.data?.pagination?.total ?? 0} accounts`}
        actions={
          isAdmin ? (
            <Button onClick={() => { setForm(emptyForm); setFieldErrors({}); setModalOpen(true) }}>
              + Add Account
            </Button>
          ) : undefined
        }
      />

      {error && <p className="text-danger text-sm mb-4">Failed to load sender accounts.</p>}

      {!isLoading && !error && tableRows.length === 0 ? (
        <EmptyState
          icon="📧"
          title="No sender accounts"
          description="Add a sender identity to start sending outreach emails via Brevo and Resend."
          action={isAdmin ? { label: '+ Add Account', onClick: () => { setForm(emptyForm); setFieldErrors({}); setModalOpen(true) } } : undefined}
        />
      ) : (
        <Table
          columns={COLUMNS}
          data={tableRows}
          loading={isLoading}
          emptyMessage="No sender accounts found."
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
        title="Add Sender Account"
      >
        <div className="space-y-4">
          <Input label="Display Name" required {...field('name')} />
          <Input label="Sender Email" type="email" required {...field('email')} />
          <Input label="Daily Limit" type="number" {...field('dailyLimit')} />
          <p className="text-xs text-muted leading-relaxed">
            Emails send via Brevo (primary) with Resend as fallback. Make sure this email domain is verified in both providers.
          </p>
          <div className="flex gap-3 pt-2">
            <Button variant="ghost" onClick={() => { setModalOpen(false); setFieldErrors({}) }} className="flex-1">
              Cancel
            </Button>
            <Button loading={saving} onClick={() => void handleCreate()} className="flex-1">
              Add Account
            </Button>
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        isOpen={confirmState.open}
        onClose={() => setConfirmState({ open: false, id: null, loading: false })}
        onConfirm={() => void handleConfirmDelete()}
        loading={confirmState.loading}
        title="Remove sender account?"
        message="This will permanently remove the sender account. Any active campaigns using it will stop sending."
        confirmLabel="Remove Account"
      />
    </DashboardLayout>
  )
}
