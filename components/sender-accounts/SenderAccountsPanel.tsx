'use client'

import { useState } from 'react'
import useSWR from 'swr'
import { TabPanelHeader } from '@/components/ui/TabLayout'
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
  updateSenderAccount,
  deleteSenderAccount,
  gmailConnectUrl,
  disconnectGmail,
  testGmail,
  type SenderAccount,
} from '@/lib/client/senderAccounts'
import { useAuth } from '@/lib/context/auth-context'
import { useBrands } from '@/lib/context/brand-context'
import { BrandField } from '@/components/brands/BrandField'
import { SignatureSelect } from '@/components/signatures/SignatureSelect'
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
  { key: 'mailbox', header: 'Gmail Mailbox' },
  { key: 'actions', header: '' },
]

interface AccountForm {
  brandId: string
  email: string
  name: string
  dailyLimit: string
  /** Null follows the brand default; an id overrides it for this account. */
  signatureId: string | null
}

const emptyForm: AccountForm = { brandId: '', email: '', name: '', dailyLimit: '50', signatureId: null }

// The display name is optional: with none, the message goes out from the bare
// address rather than "" <address>.
const OPTIONAL_FIELDS = new Set(['name'])

function validateField(name: string, value: string): string {
  if (!value.trim()) return OPTIONAL_FIELDS.has(name) ? '' : 'Required'
  if (name === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return 'Invalid email address'
  return ''
}


/** The Senders tab of the Resources page. */
export function SenderAccountsPanel() {
  const { user, isAdmin } = useAuth()
  const { activeBrand } = useBrands()
  const [page, setPage] = useState(1)
  const [modalOpen, setModalOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [form, setForm] = useState<AccountForm>(emptyForm)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [updating, setUpdating] = useState<string | null>(null)
  const [confirmState, setConfirmState] = useState<{ open: boolean; id: string | null; loading: boolean }>({
    open: false, id: null, loading: false,
  })
  // Set when the create form was opened from the "connect your Gmail" banner:
  // after the sender is created we go straight into the Gmail consent flow.
  const [connectAfterCreate, setConnectAfterCreate] = useState(false)

  const { data, error, isLoading, mutate } = useSWR(
    ['sender-accounts', page],
    () => listSenderAccounts(page),
  )

  // The connect button only exists on rows the signed-in person owns (nobody
  // can connect another person's mailbox), so an admin viewing other users'
  // senders sees no button at all and can think the feature is missing. This
  // check looks past the current page so we can offer them their own sender.
  const { data: ownCheck } = useSWR(
    user ? ['sender-accounts-own-check', user.id] : null,
    () => listSenderAccounts(1, 100),
  )
  const hasOwnSender = (ownCheck?.data?.items ?? []).some((a) => a.ownerId === user?.id)
  const showConnectBanner = Boolean(user && ownCheck && !hasOwnSender)

  const blurField = (name: string, value: string) => {
    const err = validateField(name, value)
    setFieldErrors((prev) =>
      err ? { ...prev, [name]: err } : Object.fromEntries(Object.entries(prev).filter(([k]) => k !== name)),
    )
  }

  const openCreate = () => {
    setEditingId(null)
    setConnectAfterCreate(false)
    // Preselect whatever brand the top bar is filtered to, when that is a single
    // active brand. On "All Brands" it stays empty and the person picks one.
    const preset = activeBrand && activeBrand.status === 'ACTIVE' ? activeBrand.id : ''
    setForm({ ...emptyForm, brandId: preset })
    setFieldErrors({}); setModalOpen(true)
  }

  // From the banner: prefill the signed-in person's own identity, because the
  // Gmail account they connect must match the sender email exactly.
  const openCreateOwn = () => {
    setEditingId(null)
    setConnectAfterCreate(true)
    const preset = activeBrand && activeBrand.status === 'ACTIVE' ? activeBrand.id : ''
    setForm({ ...emptyForm, brandId: preset, email: user?.email ?? '', name: user?.name ?? '' })
    setFieldErrors({}); setModalOpen(true)
  }

  const openEdit = (account: SenderAccount) => {
    setEditingId(account.id)
    setForm({
      brandId: account.brandId ?? '',
      email: account.email, name: account.name, dailyLimit: String(account.dailyLimit),
      signatureId: account.signatureId ?? null,
    })
    setFieldErrors({}); setModalOpen(true)
  }

  const handleSave = async () => {
    const newErrors: Record<string, string> = {}
    ;(['email'] as const).forEach((f) => {
      const err = validateField(f, form[f])
      if (err) newErrors[f] = err
    })
    if (!editingId && !form.brandId) newErrors.brandId = 'Select a brand.'
    if (Object.keys(newErrors).length > 0) {
      setFieldErrors(newErrors)
      toast.error('Please fix the errors below')
      return
    }

    setSaving(true)
    const dailyLimit = form.dailyLimit ? parseInt(form.dailyLimit) : undefined
    const { data: saved, error: err } = editingId
      ? await updateSenderAccount(editingId, { name: form.name, dailyLimit, signatureId: form.signatureId })
      : await createSenderAccount({ brandId: form.brandId, email: form.email, name: form.name, dailyLimit, signatureId: form.signatureId })
    setSaving(false)
    if (err) { toast.error(err); return }
    toast.success(editingId ? 'Sender account updated' : `Sender account "${form.name.trim() || form.email}" added`)
    // Banner flow: the sender now exists and is owned by this person, so go
    // straight to Google consent instead of making them find the button.
    if (!editingId && connectAfterCreate && saved?.id) {
      window.location.href = gmailConnectUrl(saved.id)
      return
    }
    setConnectAfterCreate(false)
    setModalOpen(false)
    setForm(emptyForm)
    setFieldErrors({})
    void mutate()
  }

  const handleToggleActive = async (account: SenderAccount) => {
    setUpdating(account.id)
    const { error: err } = await updateSenderAccount(account.id, { isActive: !account.isActive })
    setUpdating(null)
    if (err) { toast.error(err); return }
    toast.success(`Sender account ${account.isActive ? 'disabled' : 'enabled'}`)
    void mutate()
  }

  // ── Gmail mailbox connect (owner only; admin sees status) ────────────────
  const handleGmailDisconnect = async (id: string) => {
    const { error: err } = await disconnectGmail(id)
    if (err) { toast.error(err); return }
    toast.success('Gmail disconnected')
    void mutate()
  }

  const handleGmailTest = async (id: string) => {
    const { data: result, error: err } = await testGmail(id)
    if (err) { toast.error(err); return }
    toast.success(result?.message ?? 'Test email sent')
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
      name: a.name?.trim()
        ? <span className="font-semibold text-ink">{a.name}</span>
        : <span className="text-muted">—</span>,
      warmup: warmupBadge(a.warmupStatus),
      progress: (
        <div className="min-w-[120px]">
          <div className="flex justify-between text-xs mb-1">
            <span className="text-muted">{a.dailySent}/{a.dailyLimit}</span>
            <span className="text-muted">{pct.toFixed(0)}%</span>
          </div>
          <div className="h-1.5 bg-bg3 rounded-full overflow-hidden">
            <div
              className="h-full rounded-full transition-all"
              style={{ width: `${pct}%`, backgroundColor: pct >= 90 ? 'rgb(var(--color-danger))' : 'rgb(var(--color-accent))' }}
            />
          </div>
        </div>
      ),
      status: <Badge variant={a.isActive ? 'success' : 'neutral'} label={a.isActive ? 'Active' : 'Inactive'} />,
      mailbox: (
        <div className="flex flex-col items-start gap-1">
          {a.mailboxConnection?.status === 'CONNECTED'
            ? <Badge variant="success" label={`Gmail connected`} />
            : a.mailboxConnection
              ? <Badge variant="warning" label="Reconnect needed" />
              : <Badge variant="neutral" label="Not connected" />}
          {a.ownerId !== user?.id && a.mailboxConnection?.status !== 'CONNECTED' && (
            <span className="text-[11px] text-muted">Owner connects their Gmail</span>
          )}
        </div>
      ),
      actions: isAdmin || a.ownerId === user?.id ? (
        <div className="flex gap-2 justify-end" onClick={(e) => e.stopPropagation()}>
          {a.ownerId === user?.id && a.mailboxConnection?.status !== 'CONNECTED' && (
            <Button variant="secondary" size="sm" onClick={() => { window.location.href = gmailConnectUrl(a.id) }}>
              {a.mailboxConnection ? 'Reconnect Gmail' : 'Connect Gmail'}
            </Button>
          )}
          {a.ownerId === user?.id && a.mailboxConnection?.status === 'CONNECTED' && (
            <>
              <Button variant="ghost" size="sm" onClick={() => void handleGmailTest(a.id)}>Send test</Button>
              <Button variant="ghost" size="sm" onClick={() => void handleGmailDisconnect(a.id)}>Disconnect</Button>
            </>
          )}
          <Button variant="ghost" size="sm" onClick={() => openEdit(a)}>Edit</Button>
          <Button variant="secondary" size="sm" loading={updating === a.id} onClick={() => void handleToggleActive(a)}>
            {a.isActive ? 'Disable' : 'Enable'}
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

  // Text inputs only. `signatureId` is nullable and has its own control.
  const field = (k: 'brandId' | 'email' | 'name' | 'dailyLimit') => ({
    value: form[k],
    onChange: (v: string) => setForm((f) => ({ ...f, [k]: v })),
    onBlur: () => blurField(k, form[k]),
    error: fieldErrors[k],
  })

  return (
    <>
      <TabPanelHeader
        subtitle={`${data?.data?.pagination?.total ?? 0} accounts`}
        actions={<Button onClick={openCreate}>+ Add Sender Account</Button>}
      />

      {showConnectBanner && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-card border border-border bg-bg2 px-4 py-3">
          <div>
            <p className="font-semibold text-ink">Connect your Gmail to send from your own mailbox</p>
            <p className="text-sm text-muted">
              You don&apos;t have a sender account of your own yet. Add one with your email
              ({user?.email}) and connect Gmail — you can send yourself and still monitor everyone in Performance.
            </p>
          </div>
          <Button onClick={openCreateOwn}>Add my sender &amp; connect Gmail</Button>
        </div>
      )}

      {error && <p className="text-danger text-sm mb-4">Failed to load sender accounts.</p>}

      {!isLoading && !error && tableRows.length === 0 ? (
        <EmptyState
          icon="📧"
          title="No sender accounts"
          description="Add a sender identity, then connect its Gmail mailbox to send from your own account."
          action={{ label: 'Add Sender Account', onClick: openCreate }}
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
        onClose={() => { setModalOpen(false); setConnectAfterCreate(false); setFieldErrors({}) }}
        title={editingId ? 'Edit Sender Account' : 'Add Sender Account'}
      >
        <div className="space-y-4">
          <BrandField
            noun="sender account"
            value={form.brandId}
            onChange={(brandId) => {
              // A signature belongs to one brand, so a pending override cannot
              // survive the brand changing. Clearing it returns the account to
              // "Use Brand Default" rather than carrying an id the new brand
              // would reject.
              setForm((f) => ({ ...f, brandId, signatureId: null }))
              setFieldErrors((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => k !== 'brandId')))
            }}
            error={fieldErrors.brandId}
            disabled={Boolean(editingId)}
          />
          <Input label="Display Name" placeholder="Optional — sends from the address alone" {...field('name')} />
          <Input label="Sender Email" type="email" required disabled={Boolean(editingId)} {...field('email')} />
          <Input label="Daily Limit" type="number" min={1} max={1000} {...field('dailyLimit')} />
          <SignatureSelect
            label="Signature"
            brandId={form.brandId}
            value={form.signatureId}
            onChange={(signatureId) => setForm((f) => ({ ...f, signatureId }))}
            noneLabel="Use Brand Default"
            help="Overrides the brand default for messages sent from this account."
            disabled={saving}
          />
          <p className="text-xs text-muted leading-relaxed">
            {editingId
              ? 'Emails send via Brevo (primary) with Resend as fallback. Make sure this email domain is verified in both providers.'
              : 'The account is added disabled and cold, and sends nothing until you enable it. Adding it contacts no email provider.'}
          </p>
          <div className="flex gap-3 pt-2">
            <Button variant="ghost" disabled={saving} onClick={() => { setModalOpen(false); setConnectAfterCreate(false); setFieldErrors({}) }} className="flex-1">
              Cancel
            </Button>
            <Button loading={saving} onClick={() => void handleSave()} className="flex-1">
              {editingId ? 'Save Changes' : 'Add Account'}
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
    </>
  )
}
