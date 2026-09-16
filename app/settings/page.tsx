'use client'

import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import useSWR from 'swr'
import { format } from 'date-fns'
import { DashboardLayout } from '@/components/layout/DashboardLayout'
import { PageHeader } from '@/components/ui/PageHeader'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Badge } from '@/components/ui/Badge'
import { Table, type Column } from '@/components/ui/Table'
import { Modal } from '@/components/ui/Modal'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { EmptyState } from '@/components/ui/EmptyState'
import { useBrands } from '@/lib/context/brand-context'
import { useAuth } from '@/lib/context/auth-context'
import { MemberSenderSelect } from '@/components/settings/MemberSenderSelect'
import { listSenderAccounts } from '@/lib/client/senderAccounts'
import {
  getWorkspace,
  updateWorkspace,
  getMembers,
  inviteMember,
  deleteMember,
  type WorkspaceMember,
} from '@/lib/client/workspace'
import toast from 'react-hot-toast'

type Tab = 'workspace' | 'members'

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

export default function SettingsPage() {
  const router = useRouter()
  const { brands } = useBrands()
  const { user, loading, isAdmin } = useAuth()
  const [activeTab, setActiveTab] = useState<Tab>('workspace')
  const [workspaceName, setWorkspaceName] = useState('')
  const [emailProvider, setEmailProvider] = useState<'auto' | 'brevo' | 'resend'>('auto')
  const [saving, setSaving] = useState(false)
  const [modalOpen, setModalOpen] = useState(false)
  const [form, setForm] = useState<AddMemberForm>(emptyForm)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [addingMember, setAddingMember] = useState(false)
  const [confirmState, setConfirmState] = useState<{
    open: boolean; id: string | null; name: string; loading: boolean
  }>({ open: false, id: null, name: '', loading: false })

  const { data: workspaceData, error: workspaceError, isLoading: workspaceLoading, mutate: mutateWorkspace } = useSWR('workspace', getWorkspace)
  // Admins assign from every sender in the workspace.
  const { data: sendersData, mutate: mutateSenders } = useSWR(
    activeTab === 'members' && isAdmin ? 'settings-senders' : null,
    () => listSenderAccounts(1, 100),
  )
  const senderAccounts = sendersData?.data?.items ?? []

  const { data: membersData, isLoading: membersLoading, mutate: mutateMembers } = useSWR(
    activeTab === 'members' ? 'workspace/members' : null,
    getMembers,
  )

  useEffect(() => {
    if (!loading && !isAdmin) {
      router.replace('/dashboard')
    }
  }, [loading, isAdmin, router])

  useEffect(() => {
    if (workspaceData?.data?.name) {
      setWorkspaceName(workspaceData.data.name)
    }
    if (workspaceData?.data?.emailProvider) {
      setEmailProvider(workspaceData.data.emailProvider as 'auto' | 'brevo' | 'resend')
    }
  }, [workspaceData?.data?.name, workspaceData?.data?.emailProvider])

  const blurField = (name: string, value: string) => {
    const err = validateField(name, value)
    setFieldErrors((prev) =>
      err ? { ...prev, [name]: err } : Object.fromEntries(Object.entries(prev).filter(([k]) => k !== name)),
    )
  }

  const handleSaveWorkspace = async () => {
    if (!workspaceName.trim()) {
      toast.error('Workspace name is required')
      return
    }
    setSaving(true)
    const { error } = await updateWorkspace({ name: workspaceName.trim(), emailProvider })
    setSaving(false)
    if (error) { toast.error(error); return }
    toast.success('Workspace settings saved')
    void mutateWorkspace()
  }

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

  const workspace = workspaceData?.data

  const planVariant = (plan: string): 'success' | 'info' | 'warning' => {
    if (plan === 'ENTERPRISE') return 'warning'
    if (plan === 'PRO') return 'success'
    return 'info'
  }

  if (loading) return null

  return (
    <DashboardLayout title="Settings">
      <PageHeader title="Settings" subtitle="Manage your workspace and team" />

      <div role="tablist" aria-label="Settings sections" className="flex gap-1 mb-6 border-b border-border">
        {(['workspace', 'members'] as Tab[]).map((tab) => (
          <button
            key={tab}
            role="tab"
            aria-selected={activeTab === tab}
            onClick={() => setActiveTab(tab)}
            className={`px-4 py-2.5 text-sm font-medium capitalize transition-colors border-b-2 -mb-px ${
              activeTab === tab
                ? 'border-accent text-accent'
                : 'border-transparent text-muted hover:text-ink'
            }`}
          >
            {tab === 'workspace' ? 'Workspace' : 'Members'}
          </button>
        ))}
      </div>

      {activeTab === 'workspace' && (
        <div className="max-w-lg space-y-5">
          {workspaceError && <p role="alert" className="text-sm text-danger">Failed to load workspace settings.</p>}
          <Input
            label="Workspace Name"
            required
            value={workspaceName}
            onChange={(v) => setWorkspaceName(v)}
            disabled={workspaceLoading}
          />

          <div className="flex flex-col gap-1.5">
            <label htmlFor="email-provider" className="text-xs font-medium text-muted uppercase tracking-wide">Email Provider</label>
            <select
              id="email-provider"
              value={emailProvider}
              disabled={workspaceLoading}
              onChange={(e) => setEmailProvider(e.target.value as 'auto' | 'brevo' | 'resend')}
              className="w-full px-3 py-2.5 rounded-lg text-sm bg-bg2 border border-border text-ink outline-none focus:border-accent"
            >
              <option value="auto">Auto (Brevo → Resend fallback)</option>
              <option value="brevo">Brevo only</option>
              <option value="resend">Resend only</option>
            </select>
            <p className="text-xs text-muted leading-relaxed">
              Auto tries Brevo first within daily limits, then falls back to Resend. Force a single provider for testing.
            </p>
          </div>

          {workspace && (
            <>
              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-muted uppercase tracking-wide">Plan</span>
                <div>
                  <Badge variant={planVariant(workspace.plan)} label={workspace.plan} />
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-muted uppercase tracking-wide">Created</span>
                <span className="text-sm text-ink">
                  {format(new Date(workspace.createdAt), 'MMMM d, yyyy')}
                </span>
              </div>
            </>
          )}

          <div className="pt-2">
            <Button loading={saving} disabled={workspaceLoading || !workspace} onClick={() => void handleSaveWorkspace()}>
              Save Changes
            </Button>
          </div>
        </div>
      )}

      {activeTab === 'members' && (
        <>
          <div className="flex justify-between items-center mb-4">
            <p className="text-sm text-muted">
              {membersData?.data?.length ?? 0} member{membersData?.data?.length !== 1 ? 's' : ''}
            </p>
            <Button
              onClick={() => {
                setForm(emptyForm)
                setFieldErrors({})
                setModalOpen(true)
              }}
            >
              + Add Member
            </Button>
          </div>

          {!membersLoading && memberRows.length === 0 ? (
            <EmptyState
              icon="👥"
              title="No team members yet"
              description="Add your first team member to collaborate on leads and campaigns."
              action={{ label: '+ Add Member', onClick: () => { setForm(emptyForm); setFieldErrors({}); setModalOpen(true) } }}
            />
          ) : (
            <Table
              columns={MEMBER_COLUMNS}
              data={memberRows}
              loading={membersLoading}
              emptyMessage="No members found."
            />
          )}
        </>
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
    </DashboardLayout>
  )
}
