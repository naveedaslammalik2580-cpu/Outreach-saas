'use client'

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
  inviteMember,
  deleteMember,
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

interface AddMemberForm {
  name: string
  email: string
  password: string
  brandIds: string[]
  role: 'USER' | 'ADMIN'
}

const emptyForm: AddMemberForm = { name: '', email: '', password: '', role: 'USER', brandIds: [] }

function validateField(name: string, value: string): string {
  if (!value.trim()) return 'Required'
  if (name === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return 'Invalid email address'
  if (name === 'password' && value.length < 8) return 'At least 8 characters required'
  return ''
}

/** The Team tab of the admin Settings page: workspace members and their default senders. */
export function TeamPanel() {
  const { brands } = useBrands()
  const { user, isAdmin } = useAuth()
  const [modalOpen, setModalOpen] = useState(false)
  const [form, setForm] = useState<AddMemberForm>(emptyForm)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [addingMember, setAddingMember] = useState(false)
  const [confirmState, setConfirmState] = useState<{
    open: boolean; id: string | null; name: string; loading: boolean
  }>({ open: false, id: null, name: '', loading: false })

  // Admins assign from every sender in the workspace.
  const { data: sendersData, mutate: mutateSenders } = useSWR(
    isAdmin ? 'settings-senders' : null,
    () => listSenderAccounts(1, 100),
  )
  const senderAccounts = sendersData?.data?.items ?? []

  const { data: membersData, isLoading: membersLoading, mutate: mutateMembers } = useSWR(
    'workspace/members',
    getMembers,
  )

  const blurField = (name: string, value: string) => {
    const err = validateField(name, value)
    setFieldErrors((prev) =>
      err ? { ...prev, [name]: err } : Object.fromEntries(Object.entries(prev).filter(([k]) => k !== name)),
    )
  }

  const openAdd = useCallback(() => {
    setForm(emptyForm)
    setFieldErrors({})
    setModalOpen(true)
  }, [])

  // The button lives at the right end of the tabs row, not in its own row.
  const addMemberButton = useMemo(
    () => <Button onClick={openAdd}>+ Add Member</Button>,
    [openAdd],
  )
  useTabActions(addMemberButton)

  const handleAddMember = async () => {
    const newErrors: Record<string, string> = {}
    ;(['name', 'email', 'password'] as const).forEach((f) => {
      const err = validateField(f, form[f])
      if (err) newErrors[f] = err
    })
    if (Object.keys(newErrors).length > 0) {
      setFieldErrors(newErrors)
      return
    }

    setAddingMember(true)
    if (form.role === 'USER' && !form.brandIds.length) { setAddingMember(false); toast.error('Select at least one active brand'); return }
    const { error } = await inviteMember(form)
    setAddingMember(false)
    if (error) { setFieldErrors({ _form: error }); return }
    toast.success(`${form.name} added to workspace`)
    setModalOpen(false)
    setForm(emptyForm)
    setFieldErrors({})
    void mutateMembers()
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

      {!membersLoading && memberRows.length === 0 ? (
        <EmptyState
          icon="👥"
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

      <Modal
        isOpen={modalOpen}
        onClose={() => { setModalOpen(false); setFieldErrors({}) }}
        title="Add Team Member"
      >
        <div className="space-y-4">
          <Input
            label="Full Name"
            required
            value={form.name}
            onChange={(v) => setForm((f) => ({ ...f, name: v }))}
            onBlur={() => blurField('name', form.name)}
            error={fieldErrors.name}
          />
          <Input
            label="Email"
            type="email"
            required
            value={form.email}
            onChange={(v) => setForm((f) => ({ ...f, email: v }))}
            onBlur={() => blurField('email', form.email)}
            error={fieldErrors.email}
          />
          <Input
            label="Password"
            type="password"
            required
            value={form.password}
            onChange={(v) => setForm((f) => ({ ...f, password: v }))}
            onBlur={() => blurField('password', form.password)}
            error={fieldErrors.password}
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
            <Button loading={addingMember} onClick={() => void handleAddMember()} className="flex-1">
              Add Member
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
