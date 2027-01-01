'use client'

import { LoadError } from '@/components/ui/LoadError'

import { useCallback, useMemo, useState } from 'react'
import useSWR from 'swr'
import { format } from 'date-fns'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Badge } from '@/components/ui/Badge'
import { Table, type Column } from '@/components/ui/Table'
import { Modal } from '@/components/ui/Modal'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { EmptyState } from '@/components/ui/EmptyState'
import { TabPanelHeader, useTabActions } from '@/components/ui/TabLayout'
import { useBrands } from '@/lib/context/brand-context'
import { useAuth } from '@/lib/context/auth-context'
import { MemberSenderSelect } from '@/components/settings/MemberSenderSelect'
import { listSenderAccounts } from '@/lib/client/senderAccounts'
import {
  getMembers,
  getInvites,
  inviteMember,
  resendInvite,
  revokeInvite,
  deleteMember,
  type WorkspaceInvite,
  type WorkspaceMember,
} from '@/lib/client/workspace'
import toast from 'react-hot-toast'

const MEMBER_COLUMNS: Column<Record<string, unknown>>[] = [
  { key: 'name', header: 'Name' },
  { key: 'email', header: 'Email' },
  { key: 'role', header: 'Role' },
  { key: 'defaultSender', header: 'Default sender' },
  { key: 'joined', header: 'Joined' },
  { key: 'actions', header: '' },
]

interface InviteForm {
  email: string
  brandIds: string[]
  role: 'USER' | 'ADMIN'
}

const emptyForm: InviteForm = { email: '', role: 'USER', brandIds: [] }

function validateField(name: string, value: string): string {
  if (!value.trim()) return 'Required'
  if (name === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return 'Invalid email address'
  return ''
}

/** The Team tab of the admin Settings page: workspace members and their default senders. */
export function TeamPanel() {
  const { brands } = useBrands()
  const { user, isAdmin } = useAuth()
  const [modalOpen, setModalOpen] = useState(false)
  const [form, setForm] = useState<InviteForm>(emptyForm)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [sendingInvite, setSendingInvite] = useState(false)
  const [inviteBusyId, setInviteBusyId] = useState<string | null>(null)
  const [confirmState, setConfirmState] = useState<{
    open: boolean; id: string | null; name: string; loading: boolean
  }>({ open: false, id: null, name: '', loading: false })

  // MemberSenderSelect narrows this list to the member's connected mailboxes.
  const { data: sendersData, mutate: mutateSenders } = useSWR(
    isAdmin ? 'settings-senders' : null,
    () => listSenderAccounts(1, 100, 'team'),
  )
  const senderAccounts = sendersData?.data?.items ?? []

  const { data: membersData, error: membersError, isLoading: membersLoading, mutate: mutateMembers } = useSWR(
    'workspace/members',
    getMembers,
  )

  const { data: invitesData, error: invitesError, mutate: mutateInvites } = useSWR(
    isAdmin ? 'workspace/invites' : null,
    getInvites,
  )
  const pendingInvites = invitesData?.data ?? []

  const blurField = (name: string, value: string) => {
    const err = validateField(name, value)
    setFieldErrors((prev) =>
      err ? { ...prev, [name]: err } : Object.fromEntries(Object.entries(prev).filter(([k]) => k !== name)),
    )
  }

  const openInvite = useCallback(() => {
    setForm(emptyForm)
    setFieldErrors({})
    setModalOpen(true)
  }, [])

  // The button lives at the right end of the tabs row, not in its own row.
  const inviteButton = useMemo(
    () => <Button onClick={openInvite}>+ Invite Member</Button>,
    [openInvite],
  )
  useTabActions(inviteButton)

  const handleInvite = async () => {
    const emailError = validateField('email', form.email)
    if (emailError) {
      setFieldErrors({ email: emailError })
      return
    }
    if (form.role === 'USER' && !form.brandIds.length) {
      toast.error('Select at least one active brand')
      return
    }

    setSendingInvite(true)
    const { data, error } = await inviteMember(form)
    setSendingInvite(false)
    if (error) { setFieldErrors({ _form: error }); return }
    if (data?.warning) toast.error(data.warning)
    else toast.success(`Invite sent to ${form.email}`)
    setModalOpen(false)
    setForm(emptyForm)
    setFieldErrors({})
    void mutateInvites()
  }

  const handleResendInvite = async (invite: WorkspaceInvite) => {
    setInviteBusyId(invite.id)
    const { data, error } = await resendInvite(invite.id)
    setInviteBusyId(null)
    if (error) { toast.error(error); return }
    if (data?.warning) toast.error(data.warning)
    else toast.success(`Invite resent to ${invite.email}`)
    void mutateInvites()
  }

  const handleRevokeInvite = async (invite: WorkspaceInvite) => {
    setInviteBusyId(invite.id)
    const { error } = await revokeInvite(invite.id)
    setInviteBusyId(null)
    if (error) { toast.error(error); return }
    toast.success(`Invite to ${invite.email} revoked`)
    void mutateInvites()
  }

  const handleConfirmRemoveMember = async () => {
    if (!confirmState.id) return
    setConfirmState((s) => ({ ...s, loading: true }))
    const { error } = await deleteMember(confirmState.id)
    if (error) {
      toast.error(error)
      setConfirmState({ open: false, id: null, name: '', loading: false })
      return
    }
    toast.success(`${confirmState.name} removed from workspace`)
    setConfirmState({ open: false, id: null, name: '', loading: false })
    void mutateMembers()
  }

  const memberRows = (membersData?.data ?? []).map((m: WorkspaceMember) => ({
    id: m.id,
    name: <span className="font-semibold text-ink">{m.name}</span>,
    email: <span className="text-muted font-mono text-xs">{m.email}</span>,
    role: <Badge variant={m.role === 'ADMIN' ? 'warning' : 'info'} label={m.role} />,
    defaultSender: (
      <div onClick={(e) => e.stopPropagation()}>
        <MemberSenderSelect
          memberId={m.id}
          memberName={m.name}
          brandIds={m.role === 'ADMIN' ? undefined : (m.brandIds ?? [])}
          current={m.defaultSenderAccountId}
          senders={senderAccounts}
          onChanged={() => {
            void mutateMembers()
            void mutateSenders()
          }}
        />
      </div>
    ),
    joined: format(new Date(m.createdAt), 'MMM d, yyyy'),
    actions: m.id === user?.id ? (
      <span className="text-xs text-muted px-4">You</span>
    ) : (
      <div className="flex justify-end" onClick={(e) => e.stopPropagation()}>
        <Button
          variant="danger"
          size="sm"
          onClick={() => setConfirmState({ open: true, id: m.id, name: m.name, loading: false })}
        >
          Remove
        </Button>
      </div>
    ),
    _raw: m,
  })) as Record<string, unknown>[]

  return (
    <>
      <TabPanelHeader
        subtitle={`${membersData?.data?.length ?? 0} member${membersData?.data?.length !== 1 ? 's' : ''}`}
      />

      {membersError || membersData?.error ? (
        <LoadError subject="team members" retry={() => void mutateMembers()} />
      ) : !membersLoading && memberRows.length === 0 ? (
        <EmptyState
          icon="leads"
          title="No team members yet"
        />
      ) : (
        <Table
          columns={MEMBER_COLUMNS}
          data={memberRows}
          loading={membersLoading}
          emptyMessage="No members found."
        />
      )}

      {(invitesError || invitesData?.error) && <LoadError subject="invitations" retry={() => void mutateInvites()} />}
      {pendingInvites.length > 0 && (
        <div className="mt-6">
          <h3 className="text-sm font-semibold text-ink mb-2">Pending invites</h3>
          <div className="space-y-2">
            {pendingInvites.map((invite) => {
              const expired = new Date(invite.expiresAt) <= new Date()
              return (
                <div
                  key={invite.id}
                  className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-bg2 px-4 py-3"
                >
                  <span className="text-muted font-mono text-xs">{invite.email}</span>
                  <Badge variant={invite.role === 'ADMIN' ? 'warning' : 'info'} label={invite.role} />
                  <span className="text-xs text-muted">
                    {expired
                      ? `Expired ${format(new Date(invite.expiresAt), 'MMM d, yyyy')}`
                      : `Expires ${format(new Date(invite.expiresAt), 'MMM d, yyyy')}`}
                  </span>
                  <span className="ml-auto flex gap-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      loading={inviteBusyId === invite.id}
                      onClick={() => void handleResendInvite(invite)}
                    >
                      Resend
                    </Button>
                    <Button
                      variant="danger"
                      size="sm"
                      loading={inviteBusyId === invite.id}
                      onClick={() => void handleRevokeInvite(invite)}
                    >
                      Revoke
                    </Button>
                  </span>
                </div>
              )
            })}
          </div>
        </div>
      )}

      <Modal
        isOpen={modalOpen}
        onClose={() => { setModalOpen(false); setFieldErrors({}) }}
        title="Invite Team Member"
      >
        <div className="space-y-4">
          <Input
            label="Email"
            type="email"
            required
            value={form.email}
            onChange={(v) => setForm((f) => ({ ...f, email: v }))}
            onBlur={() => blurField('email', form.email)}
            error={fieldErrors.email}
          />

          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-muted uppercase tracking-wide">Role</label>
            <select
              value={form.role}
              onChange={(e) => setForm((f) => ({ ...f, role: e.target.value as 'USER' | 'ADMIN' }))}
              className="w-full px-3 py-2.5 rounded-lg text-sm bg-bg2 border border-border text-ink outline-none focus:border-accent"
            >
              <option value="USER">User</option>
              <option value="ADMIN">Admin</option>
            </select>
          </div>

          <fieldset className="space-y-2">
            <legend className="text-sm font-semibold">Brand assignments{form.role === 'USER' ? ' (required)' : ''}</legend>
            {brands.filter(b => b.status === 'ACTIVE').map(brand => <label key={brand.id} className="flex gap-2 text-sm">
              <input type="checkbox" checked={form.brandIds.includes(brand.id)} onChange={event => setForm(previous => ({ ...previous, brandIds: event.target.checked ? [...previous.brandIds, brand.id] : previous.brandIds.filter(id => id !== brand.id) }))} />{brand.name}
            </label>)}
          </fieldset>
          {fieldErrors._form && <p className="text-sm text-danger">{fieldErrors._form}</p>}

          <div className="flex gap-3 pt-2">
            <Button variant="ghost" onClick={() => { setModalOpen(false); setFieldErrors({}) }} className="flex-1">
              Cancel
            </Button>
            <Button loading={sendingInvite} onClick={() => void handleInvite()} className="flex-1">
              Send Invite
            </Button>
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        isOpen={confirmState.open}
        onClose={() => setConfirmState({ open: false, id: null, name: '', loading: false })}
        onConfirm={() => void handleConfirmRemoveMember()}
        loading={confirmState.loading}
        title="Remove team member?"
        message={`This will remove ${confirmState.name} from the workspace. They will lose access immediately.`}
        confirmLabel="Remove Member"
      />
    </>
  )
}
