'use client'

import { BrandSetup } from '@/components/brands/BrandSetup'

import { LoadError } from '@/components/ui/LoadError'
import { useBrands } from '@/lib/context/brand-context'

import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import type { Route } from 'next'
import useSWR from 'swr'
import { DashboardLayout } from '@/components/layout/DashboardLayout'
import { LineIcon } from '@/components/ui/LineIcon'
import { PageHeader } from '@/components/ui/PageHeader'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Badge } from '@/components/ui/Badge'
import { Table, type Column } from '@/components/ui/Table'
import { Modal } from '@/components/ui/Modal'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { EmptyState } from '@/components/ui/EmptyState'
import { listLeads, createLead, updateLead, deleteLead, markHandled, type Lead } from '@/lib/client/leads'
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
  return <Badge variant={map[stage] ?? 'neutral'} label={stage.charAt(0) + stage.slice(1).toLowerCase()} />
}

const COLUMNS: Column<Record<string, unknown>>[] = [
  { key: 'name', header: 'Name' },
  { key: 'email', header: 'Email' },
  { key: 'stage', header: 'Stage' },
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
  const { activeBrand, selectedId, ready, brands, select } = useBrands()
  const availableBrands = brands.filter(b => b.status === 'ACTIVE')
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
    ready ? ['leads', selectedId, debouncedSearch, stageFilter, page] : null,
    () => listLeads({ search: debouncedSearch || undefined, stage: stageFilter || undefined, page }),
  )

  const loadError = error || data?.error
  const filtered = Boolean(debouncedSearch || stageFilter)
  const blurField = (name: string, value: string) => {
    const err = validateField(name, value)
    setFieldErrors((prev) =>
      err ? { ...prev, [name]: err } : Object.fromEntries(Object.entries(prev).filter(([k]) => k !== name)),
    )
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
        <span className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 [overflow-wrap:anywhere]">
            <span className="block font-semibold">{leadDisplayName(l)}</span>
            {l.company && <span className="block text-xs text-muted mt-1">{l.company}</span>}
          </span>
          {l.unsubscribed && <Badge variant="neutral" label="Unsubscribed" />}
          {/* The stage column already shows REPLIED, so repeating it here would
              be noise. What the list cannot show is that it still needs a human. */}
          {needsAttention && (
            <span className="inline-flex items-center px-1.5 py-0.5 rounded text-xs font-medium bg-amber-50 text-warning">
              Needs attention
            </span>
          )}
        </span>
      ),
      email: <span className="text-muted [overflow-wrap:anywhere]">{l.email}</span>,
      stage: stageBadge(l.stage),
      actions: (
        <div className="flex gap-2 justify-end items-center" onClick={(e) => e.stopPropagation()}>
          <Button
            variant="secondary"
            size="sm"
            disabled={l.unsubscribed}
            onClick={() => setSendModal({ open: true, lead: l })}
          >
            Send email
          </Button>
          <ActionMenu
            label={`More actions for ${leadDisplayName(l)}`}
            items={[
              { label: 'Edit lead', onSelect: () => openEdit(l) },
              l.activeBatchId
                ? { label: 'View batch', onSelect: () => router.push(`/batches/${l.activeBatchId}` as Route) }
                : {
                    label: 'Add to batch',
                    onSelect: () => setBatchModal({ open: true, lead: l }),
                    disabled: l.unsubscribed,
                    hint: l.unsubscribed ? 'This lead has unsubscribed' : undefined,
                  },
              ...(needsAttention
                ? [{ label: 'Mark reply handled', onSelect: () => void handleMarkHandled(l.id) }]
                : []),
              {
                label: 'Delete lead',
                destructive: true,
                onSelect: () => setConfirmState({ open: true, id: l.id, loading: false }),
              },
            ]}
          />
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
      <PageHeader title="Leads" />

      {ready && !activeBrand && (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-border bg-bg2 p-4 text-sm">
          {availableBrands.length ? (
            <>
              <label htmlFor="lead-brand" className="font-medium">Choose a brand to add or import leads</label>
              <select id="lead-brand" className="min-w-0 max-w-full rounded-lg border border-border p-2" value="" onChange={e => select(e.target.value)}>
                <option value="" disabled>Select brand</option>
                {availableBrands.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </>
          ) : <BrandSetup />}
        </div>
      )}
      <div className="mb-5 flex flex-wrap items-center gap-2 sm:gap-3">
        <div className="relative min-w-0 flex-1 basis-36 sm:basis-60 sm:max-w-sm">
          <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted"><LineIcon name="search" size={17} /></span>
          <input type="search"
          placeholder="Search leads"
          title="Search by name, email or company"
          value={search}
          onChange={(e) => { setSearch(e.target.value); setPage(1) }}
          aria-label="Search leads"
          className="w-full min-w-0 pl-10 pr-3 py-2.5 rounded-lg text-sm bg-bg2 border border-border text-ink placeholder-muted outline-none focus:border-accent min-h-[44px] md:min-h-0"
          />
        </div>
        <select
          aria-label="Filter leads by stage"
          value={stageFilter}
          onChange={(e) => { setStageFilter(e.target.value); setPage(1) }}
          className="shrink-0 px-3 py-2.5 rounded-lg text-sm bg-bg2 border border-border text-ink outline-none focus:border-accent cursor-pointer min-h-[44px] md:min-h-0"
        >
          <option value="">All stages</option>
          {STAGES.map((s) => <option key={s} value={s}>{s.charAt(0) + s.slice(1).toLowerCase()}</option>)}
        </select>
        <div className="flex w-full flex-wrap gap-2 sm:ml-auto sm:w-auto max-sm:[&>button]:flex-1">
          <Button disabled={!activeBrand} variant="secondary" onClick={() => setImportOpen(true)}>Import leads</Button>
          <Button disabled={!activeBrand} onClick={openCreate}>
            <LineIcon name="plus" size={17} />New lead
          </Button>
        </div>
      </div>

      {!loadError && !isLoading && !!data?.data?.pagination?.total && (
        <p className="mb-3 text-sm text-muted" role="status">{data.data.pagination.total.toLocaleString()} {data.data.pagination.total === 1 ? 'lead' : 'leads'}{filtered ? ' found' : ''}</p>
      )}
      {loadError ? <LoadError subject="leads" retry={() => void mutate()} /> : !isLoading && tableRows.length === 0 ? (
        <EmptyState
          icon={filtered ? "search" : "leads"}
          title={filtered ? 'No leads match these filters' : activeBrand ? 'Add your first lead or import a list' : 'No leads yet'}
          action={filtered ? { label: 'Clear filters', onClick: () => { setSearch(''); setDebouncedSearch(''); setStageFilter(''); setPage(1) } } : undefined}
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
              {STAGES.map((s) => <option key={s} value={s}>{s.charAt(0) + s.slice(1).toLowerCase()}</option>)}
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
