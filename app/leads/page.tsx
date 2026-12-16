'use client'
import { useBrands } from '@/lib/context/brand-context'
import { useAuth } from '@/lib/context/auth-context'

import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import type { Route } from 'next'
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
import { listLeads, createLead, updateLead, deleteLead, markReplied, markHandled, type Lead } from '@/lib/client/leads'
import { joinLeadName, leadDisplayName } from '@/lib/names/leadName'
import { XlsxImportModal } from '@/components/leads/import/XlsxImportModal'
import { OneOffSendModal, usePreloadSendOptions } from '@/components/leads/OneOffSendModal'
import { AddToBatchModal } from '@/components/leads/AddToBatchModal'
import { ActionMenu } from '@/components/ui/ActionMenu'
import { Pagination } from '@/components/ui/Pagination'
import toast from 'react-hot-toast'

const STAGES = ['NEW', 'CONTACTED', 'REPLIED', 'MEETING', 'CLOSED']

const stageBadge = (stage: string) => {
  const map: Record<string, 'info' | 'warning' | 'success' | 'danger' | 'neutral'> = {
    NEW: 'info', CONTACTED: 'warning', REPLIED: 'success', MEETING: 'success', CLOSED: 'neutral',
  }
  return <Badge variant={map[stage] ?? 'neutral'} label={stage} />
}

/**
 * Header for the ownership column.
 *
 * "Owner", not "Created by": `Lead` stores a single `ownerId` and the app lets
 * an admin reassign it (`reassignLeadOwner`). There is no record of who
 * originally added the lead, so calling this column "Created by" would state
 * something the data cannot support the moment a lead is moved between members.
 */
const COLUMNS: Column<Record<string, unknown>>[] = [
  { key: 'name', header: 'Name' },
  { key: 'company', header: 'Company' },
  { key: 'email', header: 'Email' },
  { key: 'stage', header: 'Stage' },
  { key: 'owner', header: 'Owner' },
  { key: 'createdAt', header: 'Added' },
  { key: 'actions', header: '' },
]

interface NewLeadForm {
  /** One optional field; the server splits it into firstName / lastName. */
  name: string; email: string; company: string
  phone: string; notes: string; stage: string
}

const emptyForm: NewLeadForm = {
  name: '', email: '', company: '', phone: '', notes: '', stage: 'NEW',
}

/** Only the email is required; name, company and phone are optional. */
function validateField(name: string, value: string): string {
  if (name !== 'email') return ''
  if (!value.trim()) return 'Required'
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())) return 'Invalid email address'
  return ''
}

export default function LeadsPage() {
  const { user } = useAuth()
  const { activeBrand } = useBrands()
  const router = useRouter()
  const [search, setSearch] = useState('')
  const [stageFilter, setStageFilter] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [page, setPage] = useState(1)
  const [modalOpen, setModalOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [sendModal, setSendModal] = useState<{ open: boolean; lead: Lead | null }>({ open: false, lead: null })
  const [batchModal, setBatchModal] = useState<{ open: boolean; lead: Lead | null }>({ open: false, lead: null })
  const [form, setForm] = useState<NewLeadForm>(emptyForm)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [confirmState, setConfirmState] = useState<{ open: boolean; id: string | null; loading: boolean }>({
    open: false, id: null, loading: false,
  })

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search), 300)
    return () => window.clearTimeout(timer)
  }, [search])

  const openCreate = () => {
    if (!activeBrand) { toast.error('Select an active brand before creating a lead'); return }
    setEditingId(null)
    setForm(emptyForm)
    setFieldErrors({})
    setModalOpen(true)
  }

  const openEdit = (lead: Lead) => {
    setEditingId(lead.id)
    setForm({
      name: joinLeadName(lead), email: lead.email,
      company: lead.company, phone: lead.phone ?? '', notes: lead.notes ?? '', stage: lead.stage,
    })
    setFieldErrors({})
    setModalOpen(true)
  }

  const { data, error, isLoading, mutate } = useSWR(
    ['leads', debouncedSearch, stageFilter, page],
    () => listLeads({ search: debouncedSearch || undefined, stage: stageFilter || undefined, page }),
  )

  const blurField = (name: string, value: string) => {
    const err = validateField(name, value)
    setFieldErrors((prev) =>
      err ? { ...prev, [name]: err } : Object.fromEntries(Object.entries(prev).filter(([k]) => k !== name)),
    )
  }

  async function handleMarkReplied(id: string) {
    const { error: err } = await markReplied(id)
    if (err) { toast.error(err); return }
    toast.success('Marked as replied')
    void mutate()
  }

  async function handleMarkHandled(id: string) {
    const { error: err } = await markHandled(id)
    if (err) { toast.error(err); return }
    toast.success('Reply marked as handled')
    void mutate()
  }

  // The send dialog opens with its senders and templates already loaded.
  usePreloadSendOptions(data?.data?.items)

  const tableRows = (data?.data?.items ?? []).map((l) => {
    const needsAttention = !!l.repliedAt && !l.replyHandled
    return {
      id: l.id,
      name: (
        <span className="flex items-center gap-2">
          {leadDisplayName(l)}
          {/* The stage column already shows REPLIED, so repeating it here would
              be noise. What the list cannot show is that it still needs a human. */}
          {needsAttention && (
            <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-[rgba(16,185,129,0.15)] text-success border border-[rgba(16,185,129,0.3)] uppercase tracking-wide">
              Needs attention
            </span>
          )}
        </span>
      ),
      company: l.company,
      // A member only ever sees their own leads, so this reads "You" for them
      // throughout; for an admin it names the member the lead belongs to.
      owner: l.ownerId === user?.id
        ? <span className="text-ink">You</span>
        : <span className="text-muted">{l.owner?.name ?? 'Unassigned'}</span>,
      email: <span className="text-accent font-mono text-xs">{l.email}</span>,
      stage: stageBadge(l.stage),
      createdAt: format(new Date(l.createdAt), 'MMM d, yyyy'),
      actions: (
        <div className="flex gap-2 justify-end items-center" onClick={(e) => e.stopPropagation()}>
          {/* "More" first, the batch button last: the primary action sits at
              the row's right edge, where the eye ends. */}
          <ActionMenu
            label={`More actions for ${leadDisplayName(l)}`}
            items={[
              {
                label: 'Send one-off email',
                onSelect: () => setSendModal({ open: true, lead: l }),
                disabled: l.unsubscribed,
                hint: l.unsubscribed ? 'This lead has unsubscribed' : undefined,
              },
              { label: 'Edit lead', onSelect: () => openEdit(l) },
              needsAttention
                ? { label: 'Mark reply handled', onSelect: () => void handleMarkHandled(l.id) }
                : { label: 'Record external reply', onSelect: () => void handleMarkReplied(l.id) },
              {
                label: 'Delete lead',
                destructive: true,
                onSelect: () => setConfirmState({ open: true, id: l.id, loading: false }),
              },
            ]}
          />
          {/* Automated outreach is the main workflow, so it is the primary
              button. A lead already enrolled links to its batch instead. */}
          {l.activeBatchId ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => router.push(`/batches/${l.activeBatchId}` as Route)}
            >
              View batch
            </Button>
          ) : (
            <Button
              variant="primary"
              size="sm"
              disabled={l.unsubscribed}
              onClick={() => setBatchModal({ open: true, lead: l })}
            >
              Add to batch
            </Button>
          )}
        </div>
      ),
      _raw: l,
    }
  }) as Record<string, unknown>[]

  const handleSubmit = async () => {
    const newErrors: Record<string, string> = {}
    const emailErr = validateField('email', form.email)
    if (emailErr) newErrors.email = emailErr
    if (Object.keys(newErrors).length > 0) {
      setFieldErrors(newErrors)
      toast.error('Please fix the errors below')
      return
    }

    setSaving(true)
    const payload = {
      name: form.name.trim(),
      email: form.email.trim(),
      company: form.company.trim(),
      // Editing sends '' so a cleared number is actually removed.
      phone: editingId ? form.phone.trim() : form.phone.trim() || undefined,
      notes: form.notes || undefined,
      stage: form.stage,
    }
    const { error: err } = editingId
      ? await updateLead(editingId, payload)
      : await createLead(payload)
    setSaving(false)
    if (err) { toast.error(err); return }
    toast.success(editingId ? 'Lead updated' : 'Lead created')
    setModalOpen(false)
    setForm(emptyForm)
    setFieldErrors({})
    void mutate()
  }

  const handleConfirmDelete = async () => {
    if (!confirmState.id) return
    setConfirmState((s) => ({ ...s, loading: true }))
    const { error: err } = await deleteLead(confirmState.id)
    if (err) {
      toast.error(err)
      setConfirmState({ open: false, id: null, loading: false })
      return
    }
    toast.success('Lead deleted')
    setConfirmState({ open: false, id: null, loading: false })
    void mutate()
  }

  const field = (k: keyof NewLeadForm) => ({
    value: form[k],
    onChange: (v: string) => setForm((f) => ({ ...f, [k]: v })),
    onBlur: () => blurField(k, form[k]),
    error: fieldErrors[k],
  })

  return (
    <DashboardLayout title="Leads">
      <PageHeader
        title="Leads"
        subtitle={`${data?.data?.pagination?.total ?? 0} total`}
      />

      <div className="flex flex-wrap items-center gap-3 mb-5">
        <input
          placeholder="Search name, email, company…"
          value={search}
          onChange={(e) => { setSearch(e.target.value); setPage(1) }}
          aria-label="Search leads"
          className="flex-1 min-w-[200px] max-w-md px-3 py-2.5 rounded-lg text-sm bg-bg2 border border-border text-ink placeholder-muted outline-none focus:border-accent min-h-[44px] md:min-h-0"
        />
        <select
          aria-label="Filter leads by stage"
          value={stageFilter}
          onChange={(e) => { setStageFilter(e.target.value); setPage(1) }}
          className="shrink-0 px-3 py-2.5 rounded-lg text-sm bg-bg2 border border-border text-ink outline-none focus:border-accent cursor-pointer min-h-[44px] md:min-h-0"
        >
          <option value="">All Stages</option>
          {STAGES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <div className="flex gap-2 shrink-0 ml-auto">
          <Button variant="ghost" onClick={() => activeBrand ? setImportOpen(true) : toast.error('Select an active brand before importing')}>Import Excel</Button>
          <Button onClick={openCreate}>
            + New Lead
          </Button>
        </div>
      </div>

      {error && <p className="text-danger text-sm mb-4">Failed to load leads.</p>}

      {!isLoading && !error && tableRows.length === 0 ? (
        <EmptyState
          icon="👤"
          title="No leads yet"
          description="Add your first lead to start managing your pipeline."
          action={{ label: '+ New Lead', onClick: openCreate }}
        />
      ) : (
        <Table
          columns={COLUMNS}
          data={tableRows}
          loading={isLoading}
          emptyMessage="No leads found."
          onRowClick={(row) => {
            const raw = row['_raw'] as Lead
            router.push(`/leads/${raw.id}`)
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

      <XlsxImportModal
        isOpen={importOpen}
        onClose={() => setImportOpen(false)}
        onSuccess={() => void mutate()}
      />

      {batchModal.lead && (
        <AddToBatchModal
          isOpen={batchModal.open}
          onClose={() => setBatchModal({ open: false, lead: null })}
          leadIds={[batchModal.lead.id]}
          ownerId={batchModal.lead.ownerId}
          onDone={(id) => { void mutate(); router.push(`/batches/${id}` as Route) }}
        />
      )}
      {sendModal.lead && (
        <OneOffSendModal
          isOpen={sendModal.open}
          onClose={() => setSendModal({ open: false, lead: null })}
          lead={sendModal.lead}
          onSuccess={() => void mutate()}
        />
      )}

      <Modal
        isOpen={modalOpen}
        onClose={() => { setModalOpen(false); setFieldErrors({}) }}
        title={editingId ? 'Edit Lead' : 'New Lead'}
      >
        <div className="space-y-4">
          <Input label="Name" placeholder="Optional" {...field('name')} />
          <Input label="Email" type="email" required {...field('email')} />
          <Input label="Company" placeholder="Optional" {...field('company')} />
          <Input label="Phone" type="tel" placeholder="Optional" {...field('phone')} />
          <div className="flex flex-col gap-1.5">
            <label htmlFor="lead-stage" className="text-xs font-medium text-muted uppercase tracking-wide">Stage</label>
            <select
              id="lead-stage"
              value={form.stage}
              onChange={(e) => setForm((f) => ({ ...f, stage: e.target.value }))}
              className="w-full px-3 py-2.5 rounded-lg text-sm bg-bg2 border border-border text-ink outline-none focus:border-accent"
            >
              {STAGES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="lead-notes" className="text-xs font-medium text-muted uppercase tracking-wide">Notes</label>
            <textarea
              id="lead-notes"
              value={form.notes}
              onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
              rows={3}
              className="w-full px-3 py-2.5 rounded-lg text-sm bg-bg2 border border-border text-ink placeholder-muted outline-none focus:border-accent resize-y"
            />
          </div>
          <div className="flex gap-3 pt-2">
            <Button variant="ghost" disabled={saving} onClick={() => { setModalOpen(false); setFieldErrors({}) }} className="flex-1">
              Cancel
            </Button>
            <Button loading={saving} onClick={() => void handleSubmit()} className="flex-1">
              {editingId ? 'Save Changes' : 'Create Lead'}
            </Button>
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        isOpen={confirmState.open}
        onClose={() => setConfirmState({ open: false, id: null, loading: false })}
        onConfirm={() => void handleConfirmDelete()}
        loading={confirmState.loading}
        title="Delete lead?"
        message="This will permanently remove the lead and all associated data. This cannot be undone."
        confirmLabel="Delete Lead"
      />
    </DashboardLayout>
  )
}
