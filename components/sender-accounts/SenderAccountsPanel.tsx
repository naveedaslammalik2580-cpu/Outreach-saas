'use client'

import { BrandSetup } from '@/components/brands/BrandSetup'

import { LoadError } from '@/components/ui/LoadError'

import { useCallback, useEffect, useMemo, useState } from 'react'
import useSWR from 'swr'
import { useTabActions } from '@/components/ui/TabLayout'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Pagination } from '@/components/ui/Pagination'
import { Modal } from '@/components/ui/Modal'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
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


type MailboxView = 'mine' | 'team'
export function SenderAccountsPanel() {
  const { user, isAdmin } = useAuth()
  const { activeBrand, selectedId, ready, brands } = useBrands()
  const hasActiveBrand = brands.some(b => b.status === 'ACTIVE')
  const [selectedView, setSelectedView] = useState<MailboxView>('mine')
  const view = isAdmin ? selectedView : 'mine'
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
  const [disconnectId, setDisconnectId] = useState('')
  const [disconnecting, setDisconnecting] = useState(false)
  useEffect(() => {
    const url = new URL(window.location.href)
    const status = url.searchParams.get('mailbox')
    if (!status) return
    url.searchParams.delete('mailbox')
    window.history.replaceState(window.history.state, '', url)
    if (status === 'connected') toast.success('Gmail connected. Enable the mailbox when you are ready to send.')
    else if (status === 'cancelled') toast('Connection cancelled. No changes were made.')
    else toast.error(({
      'email-mismatch': 'Choose the Google account that matches your sender address.',
      'scope-not-granted': 'Allow Gmail sending when you reconnect.',
      'stale-consent': 'The mailbox changed. Refresh and reconnect if needed.',
      'not-configured': 'Google sign-in is unavailable. Contact your workspace administrator.',
    } as Record<string, string>)[status] ?? 'Gmail could not connect. Check the account and try again.')
  }, [])
  const [testingIds, setTestingIds] = useState<ReadonlySet<string>>(new Set())

  // Never retain rows across users, brands or personal/team view changes.
  const { data, error, isLoading, mutate } = useSWR(
    ready ? ['sender-accounts', selectedId, user?.id, view, page] : null,
    () => listSenderAccounts(page, 20, view),
    { keepPreviousData: false },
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
    () => <Button onClick={openCreateOwn}>Connect Gmail</Button>,
    [openCreateOwn],
  )
  useTabActions(view === 'mine' && hasActiveBrand && data?.data?.items.length ? addSenderButton : null)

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

  const accounts = (data?.data?.items ?? []).filter(a => view === 'team' || a.ownerId === user?.id)

  // Text inputs only. `signatureId` is nullable and has its own control.
  const field = (k: 'brandId' | 'email' | 'name' | 'dailyLimit') => ({
    value: form[k],
    onChange: (v: string) => setForm((f) => ({ ...f, [k]: v })),
    onBlur: () => blurField(k, form[k]),
    error: fieldErrors[k],
  })

  return (
    <>
      {isAdmin && (
        <div role="group" aria-label="Mailbox view" className="mb-5 inline-flex max-w-full rounded-xl border border-border bg-bg2 p-1 shadow-sm">
          {(['mine', 'team'] as const).map(option => (
            <button key={option} type="button" aria-pressed={view === option}
              onClick={() => { setMenuId(null); setPage(1); setSelectedView(option) }}
              className={'min-h-10 rounded-lg px-3 text-sm font-medium ' +
                (view === option ? 'bg-[#efecff] text-accent' : 'text-muted hover:bg-bg3 hover:text-ink')}>
              {option === 'mine' ? 'My mailboxes' : 'Team mailboxes'}
            </button>
          ))}
        </div>
      )}
      {loadError && <LoadError subject="mailboxes" retry={() => void mutate()} />}

      {!ready || isLoading ? (
        <p className="text-muted text-sm">Loading sender accounts…</p>
      ) : !loadError && !accounts.length && view === 'team' ? (
        <p className="rounded-2xl border border-border bg-bg2 px-5 py-10 text-center text-sm text-muted">No team mailboxes for the selected brands.</p>
      ) : !loadError && accounts.length === 0 ? (
        <div className="rounded-2xl bg-bg2 border border-border shadow-sm overflow-hidden">
          <div className="bg-gradient-to-br from-bg3 to-bg2 p-5 sm:p-8">
            <span className="inline-flex rounded-xl p-3 bg-bg2 text-accent border border-border shadow-sm">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="2" y="5" width="20" height="15" rx="4"/><path d="m3 7 9 7 9-7"/></svg>
            </span>
            <h2 className="text-xl font-semibold text-ink tracking-tight mt-4">{hasActiveBrand ? 'Connect your first mailbox' : 'Set up a brand first'}</h2>
            <p className="mt-2 mb-5 text-sm leading-relaxed max-w-md text-muted">Send from your own Gmail address. Google handles sign-in. This connection only requests permission to send mail and identify your account.</p>
            {hasActiveBrand ? <Button onClick={openCreateOwn}>Connect Gmail</Button> : <BrandSetup />}
          </div>
          <ol className="grid lg:grid-cols-3 gap-5 p-6 border-t border-border">
            {['Enter your sender address', 'Allow sending in Google', 'Enable your mailbox'].map((label,i) =>
              <li key={label} className="flex items-center gap-3 text-sm font-medium text-ink"><span className="rounded-full bg-bg3 text-accent text-xs px-2.5 py-1">{i+1}</span>{label}</li>)}
          </ol>
        </div>
      ) : (
        <div className="space-y-3">
          {accounts.map((a) => {
            const connected = a.mailboxConnection?.status === 'CONNECTED'
            const brandName = brands.find(b => b.id === a.brandId)?.name
            const canManage = isAdmin || a.ownerId === user?.id
            return (
              <div key={a.id} className="flex flex-wrap items-center gap-x-5 gap-y-3 rounded-2xl border border-border bg-bg2 px-5 py-5 shadow-sm">
                <div className="min-w-0 break-words flex-1 basis-48">
                  {view === 'team' && (
                    <p className="mb-1 text-xs font-medium text-muted">
                      {a.ownerId === user?.id ? 'You' : a.owner?.name || 'Team member'}
                      {brandName && ' · ' + brandName}
                    </p>
                  )}
                  <div className="font-semibold text-ink">{a.name?.trim() || a.email}</div>
                  {a.name?.trim() && a.name.trim() !== a.email && <div className="text-sm text-muted">{a.email}</div>}
                </div>
                <div className="text-sm text-muted">
                  <span className="font-semibold text-ink">{a.dailySent}/{effectiveSenderDailyLimit(a)}</span> used today
                  <div className="mt-2 mb-1 h-1.5 w-32 bg-border rounded-full overflow-hidden"><div className="bg-accent h-full rounded-full" style={{ width: Math.min(100, 100 * a.dailySent / Math.max(1, effectiveSenderDailyLimit(a))) + '%' }} /></div>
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
                  <div className="ml-auto flex flex-wrap items-center gap-2">
                    {connected && !a.isActive && <Button size="sm" loading={updating === a.id} onClick={() => void handleToggleActive(a)}>Enable sending</Button>}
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
                        <div className="absolute right-0 top-full z-20 mt-1 w-48 rounded-xl border border-border bg-bg2 p-1 shadow-lg">
                          <button className="block w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-bg3" onClick={() => { setMenuId(null); openEdit(a) }}>Edit</button>
                          <button className="block w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-bg3" disabled={updating === a.id} onClick={() => { setMenuId(null); void handleToggleActive(a) }}>{a.isActive ? 'Disable' : 'Enable'}</button>
                          {a.ownerId === user?.id && a.mailboxConnection && a.mailboxConnection.status !== 'REVOKED' && (
                            <button className="block w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-bg3" onClick={() => { setMenuId(null); setDisconnectId(a.id) }}>Disconnect Gmail</button>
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
              : 'Continue to Google using this exact email address. Sending stays off until you enable the mailbox.'}
          </p>
          <div className="flex gap-3 pt-2">
            <Button variant="ghost" disabled={saving} onClick={() => { setModalOpen(false); setConnectAfterCreate(false); setFieldErrors({}) }} className="flex-1">
              Cancel
            </Button>
            <Button loading={saving} onClick={() => void handleSave()} className="flex-1">
              {editingId ? 'Save Changes' : 'Continue to Google'}
            </Button>
          </div>
        </div>
      </Modal>

      <ConfirmDialog isOpen={!!disconnectId} onClose={() => setDisconnectId('')} loading={disconnecting}
        title="Disconnect Gmail?" confirmLabel="Disconnect"
        message="Pending emails cannot send from this mailbox until you reconnect. Messages already processing may still go out."
        onConfirm={async () => {
          setDisconnecting(true)
          try { await handleGmailDisconnect(disconnectId) }
          finally { setDisconnecting(false); setDisconnectId('') }
        }} />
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
