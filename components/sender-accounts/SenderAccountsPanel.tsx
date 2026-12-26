'use client'

import { useCallback, useMemo, useState } from 'react'
import useSWR from 'swr'
import { useTabActions } from '@/components/ui/TabLayout'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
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
import { effectiveSenderDailyLimit } from '@/lib/workflow/constants'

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
  const { activeBrand, selectedId, ready } = useBrands()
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
  // The one add button creates the signed-in person's own sender: after it is
  // created we go straight into the Gmail consent flow.
  const [connectAfterCreate, setConnectAfterCreate] = useState(false)
  const [menuId, setMenuId] = useState<string | null>(null)
  // Per-account in-flight test sends: a double-click must not send two test
  // emails (each now also reserves daily quota server-side).
  const [testingIds, setTestingIds] = useState<ReadonlySet<string>>(new Set())

  // Keyed by the selected brand and gated on brand readiness: without the
  // brand in the key, an empty list fetched before the brand context settled
  // (or under another filter) stayed cached and All Brands showed no senders.
  const { data, error, isLoading, mutate } = useSWR(
    ready ? ['sender-accounts', selectedId, page] : null,
    () => listSenderAccounts(page),
    { keepPreviousData: true },
  )
  // The fetcher resolves with { data: null, error } instead of throwing, so
  // SWR's own error is undefined on an API failure and the panel used to show
  // the empty state ("No sender accounts") for a failed load.
  const loadError = error || data?.error

  const blurField = (name: string, value: string) => {
    const err = validateField(name, value)
    setFieldErrors((prev) =>
      err ? { ...prev, [name]: err } : Object.fromEntries(Object.entries(prev).filter(([k]) => k !== name)),
    )
  }

  // The single top-right button: prefill the signed-in person's own identity,
  // because the Gmail account they connect must match the sender email exactly.
  // Works whether or not they already own a sender (they may add another).
  const openCreateOwn = useCallback(() => {
    setEditingId(null)
    setConnectAfterCreate(true)
    const preset = activeBrand && activeBrand.status === 'ACTIVE' ? activeBrand.id : ''
    setForm({ ...emptyForm, brandId: preset, email: user?.email ?? '', name: user?.name ?? '' })
    setFieldErrors({}); setModalOpen(true)
  }, [activeBrand, user])

  // The button lives at the right end of the tabs row, not in its own row.
  const addSenderButton = useMemo(
    () => <Button onClick={openCreateOwn}>Add my sender &amp; connect Gmail</Button>,
    [openCreateOwn],
  )
  useTabActions(addSenderButton)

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
    // Own-sender flow: the sender now exists and is owned by this person, so go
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
    const { data, error: err } = await disconnectGmail(id)
    if (err) { toast.error(err); return }
    if (data && !data.googleGrantRevoked) {
      // Local row is gone but Google may still hold the grant — say so
      // instead of a clean success the server did not confirm.
      toast.error(data.warning ?? 'Disconnected locally, but Google did not confirm the permission was revoked.')
    } else {
      toast.success('Gmail disconnected')
    }
    void mutate()
  }

  const handleGmailTest = async (id: string) => {
    if (testingIds.has(id)) return
    setTestingIds((prev) => new Set(prev).add(id))
    try {
      const { data: result, error: err } = await testGmail(id)
      if (err) { toast.error(err); return }
      toast.success(result?.message ?? 'Test email sent')
      void mutate()
    } finally {
      setTestingIds((prev) => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
    }
  }

  const handleConfirmDelete = async () => {
    if (!confirmState.id) return
    setConfirmState((s) => ({ ...s, loading: true }))
    const { data, error: err } = await deleteSenderAccount(confirmState.id)
    if (err) {
      toast.error(err)
      setConfirmState({ open: false, id: null, loading: false })
      return
    }
    if (data?.warning) toast.error(data.warning)
    else toast.success('Sender account removed')
    setConfirmState({ open: false, id: null, loading: false })
    void mutate()
  }

  const accounts = data?.data?.items ?? []

  // Text inputs only. `signatureId` is nullable and has its own control.
  const field = (k: 'brandId' | 'email' | 'name' | 'dailyLimit') => ({
    value: form[k],
    onChange: (v: string) => setForm((f) => ({ ...f, [k]: v })),
    onBlur: () => blurField(k, form[k]),
    error: fieldErrors[k],
  })

  return (
    <>
      {loadError && <p className="text-danger text-sm mb-4">Failed to load sender accounts. Please reload.</p>}

      {isLoading ? (
        <p className="text-muted text-sm">Loading sender accounts…</p>
      ) : !loadError && accounts.length === 0 ? (
        <EmptyState icon="📧" title="No sender accounts" />
      ) : (
        <div className="space-y-3">
          {accounts.map((a) => {
            const connected = a.mailboxConnection?.status === 'CONNECTED'
            const canManage = isAdmin || a.ownerId === user?.id
            return (
              <div key={a.id} className="flex flex-wrap items-center gap-x-5 gap-y-3 rounded-2xl border border-border bg-surface px-5 py-4">
                <div className="min-w-[200px]">
                  <div className="font-semibold text-ink">{a.name?.trim() || a.email}</div>
                  <div className="text-sm text-muted">{a.email}</div>
                </div>
                <div className="text-sm text-muted">
                  <span className="font-semibold text-ink">{a.dailySent}/{effectiveSenderDailyLimit(a)}</span> today
                  {effectiveSenderDailyLimit(a) < a.dailyLimit && (
                    <span className="block text-xs">Daily sending limit while this mailbox warms up (configured {a.dailyLimit})</span>
                  )}
                </div>
                <span className={`rounded-full px-3 py-1 text-xs font-semibold ${connected ? 'bg-success/10 text-success' : a.mailboxConnection ? 'bg-warning/10 text-warning' : 'bg-bg3 text-muted'}`}>
                  {connected ? 'Gmail connected' : a.mailboxConnection?.status === 'REVOKED' ? 'Gmail disconnected' : a.mailboxConnection ? 'Reconnect needed' : 'Not connected'}
                </span>
                {a.ownerId !== user?.id && !connected && <span className="text-xs text-muted">Owner connects their Gmail</span>}
                {!a.isActive && <span className="text-xs font-semibold text-muted">Inactive</span>}
                {canManage && (
                  <div className="ml-auto flex items-center gap-2">
                    {a.ownerId === user?.id && (connected ? (
                      <Button variant="secondary" size="sm" loading={testingIds.has(a.id)} disabled={testingIds.has(a.id)} onClick={() => void handleGmailTest(a.id)}>Send test</Button>
                    ) : (
                      <Button variant="secondary" size="sm" onClick={() => { window.location.href = gmailConnectUrl(a.id) }}>
                        {a.mailboxConnection ? 'Reconnect Gmail' : 'Connect Gmail'}
                      </Button>
                    ))}
                    <div className="relative">
                      <Button variant="ghost" size="sm" aria-label="More actions" onClick={() => setMenuId(menuId === a.id ? null : a.id)}>⋯</Button>
                      {menuId === a.id && (
                        <div className="absolute right-0 top-full z-20 mt-1 w-48 rounded-xl border border-border bg-surface p-1 shadow-lg">
                          <button className="block w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-bg3" onClick={() => { setMenuId(null); openEdit(a) }}>Edit</button>
                          <button className="block w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-bg3" disabled={updating === a.id} onClick={() => { setMenuId(null); void handleToggleActive(a) }}>{a.isActive ? 'Disable' : 'Enable'}</button>
                          {a.ownerId === user?.id && a.mailboxConnection && a.mailboxConnection.status !== 'REVOKED' && (
                            <button className="block w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-bg3" onClick={() => { setMenuId(null); void handleGmailDisconnect(a.id) }}>Disconnect Gmail</button>
                          )}
                          {(!a.mailboxConnection || a.ownerId === user?.id) && <button className="block w-full rounded-lg px-3 py-2 text-left text-sm text-danger hover:bg-bg3" onClick={() => { setMenuId(null); setConfirmState({ open: true, id: a.id, loading: false }) }}>Delete</button>}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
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
              ? 'Connect Gmail for this address before sending.'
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
        message="This will permanently remove the sender account. Check any scheduled batches that use it before continuing."
        confirmLabel="Remove Account"
      />
    </>
  )
}
