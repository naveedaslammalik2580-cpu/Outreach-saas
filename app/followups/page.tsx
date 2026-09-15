'use client'

import { useState } from 'react'
import useSWR from 'swr'
import { format, isPast } from 'date-fns'
import { DashboardLayout } from '@/components/layout/DashboardLayout'
import { PageHeader } from '@/components/ui/PageHeader'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import { Modal } from '@/components/ui/Modal'
import { Input } from '@/components/ui/Input'
import { FollowUpRowSkeleton } from '@/components/ui/Skeleton'
import { EmptyState } from '@/components/ui/EmptyState'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import {
  getFollowUps,
  createFollowUp,
  updateFollowUp,
  deleteFollowUp as apiDeleteFollowUp,
  markFollowUpDone,
  type FollowUp,
  type CreateFollowUpData,
} from '@/lib/client/followups'
import { listLeads } from '@/lib/client/leads'
import { leadDisplayName } from '@/lib/leads/name'
import { AutomatedStepsList } from '@/components/followups/AutomatedStepsList'
import toast from 'react-hot-toast'

type Tab = 'pending' | 'completed'

/** Automatic emails and human tasks are different things; keep them apart. */
type Section = 'automated' | 'tasks'

interface CreateForm {
  leadId: string
  scheduledAt: string
  note: string
}

const emptyForm: CreateForm = { leadId: '', scheduledAt: '', note: '' }

export default function FollowUpsPage() {
  const [section, setSection] = useState<Section>('automated')
  const [tab, setTab] = useState<Tab>('pending')
  const [modalOpen, setModalOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [form, setForm] = useState<CreateForm>(emptyForm)
  const [saving, setSaving] = useState(false)
  const [markingId, setMarkingId] = useState<string | null>(null)
  const [confirmState, setConfirmState] = useState<{ open: boolean; id: string | null; loading: boolean }>({
    open: false, id: null, loading: false,
  })

  const { data: pendingData, isLoading: pendingLoading, error: pendingError, mutate: mutatePending } = useSWR(
    'followups-pending',
    () => getFollowUps(false),
  )

  const { data: completedData, isLoading: completedLoading, error: completedError, mutate: mutateCompleted } = useSWR(
    tab === 'completed' ? 'followups-completed' : null,
    () => getFollowUps(true),
  )

  // The lead picker for a new follow-up. Without a limit this was the API's
  // default page of 20, so a follow-up could not be created for any older lead.
  // 100 is the API maximum; a searchable picker is the complete answer.
  const { data: leadsData } = useSWR('leads-picker-100', () => listLeads({ limit: 100 }))

  const pendingFollowUps = pendingData?.data ?? []
  const completedFollowUps = completedData?.data ?? []
  const leads = leadsData?.data?.items ?? []

  const overdueCount = pendingFollowUps.filter((f) => isPast(new Date(f.scheduledAt))).length

  const openCreate = () => {
    setEditingId(null); setForm(emptyForm); setModalOpen(true)
  }

  const openEdit = (followUp: FollowUp) => {
    setEditingId(followUp.id)
    setForm({
      leadId: followUp.leadId,
      scheduledAt: format(new Date(followUp.scheduledAt), "yyyy-MM-dd'T'HH:mm"),
      note: followUp.note ?? '',
    })
    setModalOpen(true)
  }

  const handleSave = async () => {
    if (!form.leadId || !form.scheduledAt) {
      toast.error('Lead and scheduled date are required')
      return
    }
    setSaving(true)
    const payload = { scheduledAt: new Date(form.scheduledAt).toISOString(), note: form.note || undefined }
    const { error } = editingId
      ? await updateFollowUp(editingId, payload)
      : await createFollowUp({ leadId: form.leadId, ...payload } as CreateFollowUpData)
    setSaving(false)
    if (error) { toast.error(error); return }
    toast.success(editingId ? 'Follow-up updated' : 'Follow-up created')
    setModalOpen(false)
    setForm(emptyForm)
    void mutatePending()
  }

  const handleMarkDone = async (id: string) => {
    setMarkingId(id)
    const { error } = await markFollowUpDone(id)
    setMarkingId(null)
    if (error) { toast.error(error); return }
    toast.success('Marked as done')
    void mutatePending()
    void mutateCompleted()
  }

  const handleConfirmDelete = async () => {
    if (!confirmState.id) return
    setConfirmState((s) => ({ ...s, loading: true }))
    const { error } = await apiDeleteFollowUp(confirmState.id)
    if (error) {
      toast.error(error)
      setConfirmState({ open: false, id: null, loading: false })
      return
    }
    toast.success('Follow-up deleted')
    setConfirmState({ open: false, id: null, loading: false })
    void mutatePending()
    void mutateCompleted()
  }

  return (
    <DashboardLayout title="Follow-ups">
      <PageHeader
        title="Follow-ups"
        subtitle={
          section === 'automated'
            ? 'Emails your approved sequences send automatically'
            : `Reminders you complete yourself · ${pendingFollowUps.length} pending · ${overdueCount} overdue`
        }
        actions={section === 'tasks' ? <Button onClick={openCreate}>+ New task</Button> : undefined}
      />

      <div
        role="tablist"
        aria-label="Follow-up type"
        className="flex gap-1 mb-5 border-b border-border"
      >
        {([
          { value: 'automated' as Section, label: 'Automated emails' },
          { value: 'tasks' as Section, label: 'My tasks' },
        ]).map((item) => (
          <button
            key={item.value}
            role="tab"
            aria-selected={section === item.value}
            onClick={() => setSection(item.value)}
            className={`px-4 py-2.5 text-sm font-semibold transition-colors border-b-2 -mb-px ${
              section === item.value
                ? 'border-accent text-accent'
                : 'border-transparent text-muted hover:text-ink'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {section === 'automated' && <AutomatedStepsList />}

      {section === 'tasks' && (
        <>
      <p className="text-sm text-muted mb-4">
        Reminders for a person to act on — a call, a nudge, a piece of research. Completing one
        records that <em>you</em> did it; it never sends an email.
      </p>

      <div role="tablist" aria-label="Task status" className="flex gap-1 mb-5 border-b border-border">
        {(['pending', 'completed'] as Tab[]).map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={`px-4 py-2.5 text-sm font-medium capitalize transition-colors border-b-2 -mb-px ${
              tab === t
                ? 'border-accent text-accent'
                : 'border-transparent text-muted hover:text-ink'
            }`}
          >
            {t}
            {t === 'pending' && pendingFollowUps.length > 0 && (
              <span className="ml-1.5 text-xs bg-[rgba(79,142,247,0.15)] text-accent px-1.5 py-0.5 rounded-full">
                {pendingFollowUps.length}
              </span>
            )}
          </button>
        ))}
      </div>

      {tab === 'pending' && (
        <>
          {pendingError && <p role="alert" className="text-sm text-danger mb-4">Failed to load pending follow-ups.</p>}
          {pendingLoading && (
            <div className="space-y-2">
              {Array.from({ length: 3 }).map((_, i) => <FollowUpRowSkeleton key={i} />)}
            </div>
          )}
          {!pendingLoading && !pendingError && pendingFollowUps.length === 0 && (
            <EmptyState
              icon="🔔"
              title="No pending follow-ups"
              description="Schedule a follow-up and it will appear here when it's due."
              action={{ label: '+ New Follow-up', onClick: openCreate }}
            />
          )}
          {!pendingLoading && pendingFollowUps.length > 0 && (
            <div className="space-y-2">
              {pendingFollowUps.map((f) => (
                <FollowUpRow
                  key={f.id}
                  followUp={f}
                  overdue={isPast(new Date(f.scheduledAt))}
                  loading={markingId === f.id}
                  onDone={() => void handleMarkDone(f.id)}
                  onEdit={() => openEdit(f)}
                  onDelete={() => setConfirmState({ open: true, id: f.id, loading: false })}
                />
              ))}
            </div>
          )}
        </>
      )}

      {tab === 'completed' && (
        <>
          {completedError && <p role="alert" className="text-sm text-danger mb-4">Failed to load completed follow-ups.</p>}
          {completedLoading && (
            <div className="space-y-2">
              {Array.from({ length: 3 }).map((_, i) => <FollowUpRowSkeleton key={i} />)}
            </div>
          )}
          {!completedLoading && !completedError && completedFollowUps.length === 0 && (
            <EmptyState
              icon="✓"
              title="No completed follow-ups yet"
              description="Follow-ups you mark as done will appear here."
            />
          )}
          {!completedLoading && completedFollowUps.length > 0 && (
            <div className="space-y-2">
              {completedFollowUps.map((f) => (
                <FollowUpRow key={f.id} followUp={f} overdue={false} done />
              ))}
            </div>
          )}
        </>
      )}

      <Modal
        isOpen={modalOpen}
        onClose={() => { setModalOpen(false); setForm(emptyForm) }}
        title={editingId ? 'Edit Follow-up' : 'New Follow-up'}
      >
        <div className="space-y-4">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="followup-lead" className="text-xs font-bold text-muted uppercase tracking-wider">Lead</label>
            <select
              id="followup-lead"
              disabled={Boolean(editingId)}
              value={form.leadId}
              onChange={(e) => setForm((f) => ({ ...f, leadId: e.target.value }))}
              className="w-full px-3 py-2.5 rounded-lg text-sm bg-bg2 border border-border text-ink outline-none focus:border-accent"
            >
              <option value="">Select a lead…</option>
              {leads.map((l) => (
                <option key={l.id} value={l.id}>
                  {leadDisplayName(l)}{l.company ? ` — ${l.company}` : ''}
                </option>
              ))}
            </select>
          </div>
          <Input
            label="Scheduled Date & Time"
            type="datetime-local"
            value={form.scheduledAt}
            onChange={(v) => setForm((f) => ({ ...f, scheduledAt: v }))}
            required
          />
          <div className="flex flex-col gap-1.5">
            <label htmlFor="followup-note" className="text-xs font-bold text-muted uppercase tracking-wider">
              Note <span className="text-muted font-normal normal-case">(optional)</span>
            </label>
            <textarea
              id="followup-note"
              value={form.note}
              onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))}
              rows={3}
              placeholder="What do you need to follow up on?"
              className="w-full px-3 py-2.5 rounded-lg text-sm bg-bg2 border border-border text-ink placeholder-muted outline-none focus:border-accent resize-y"
            />
          </div>
          <div className="flex gap-3 pt-1">
            <Button variant="ghost" disabled={saving} onClick={() => { setModalOpen(false); setForm(emptyForm) }} className="flex-1">
              Cancel
            </Button>
            <Button loading={saving} onClick={() => void handleSave()} className="flex-1">
              {editingId ? 'Save Changes' : 'Create Follow-up'}
            </Button>
          </div>
        </div>
      </Modal>
      <ConfirmDialog
        isOpen={confirmState.open}
        onClose={() => setConfirmState({ open: false, id: null, loading: false })}
        onConfirm={() => void handleConfirmDelete()}
        loading={confirmState.loading}
        title="Delete task?"
        message="This will permanently remove this task. This cannot be undone."
        confirmLabel="Delete task"
      />
        </>
      )}
    </DashboardLayout>
  )
}

interface FollowUpRowProps {
  followUp: FollowUp
  overdue: boolean
  loading?: boolean
  done?: boolean
  onDone?: () => void
  onEdit?: () => void
  onDelete?: () => void
}

function FollowUpRow({
  followUp,
  overdue,
  loading = false,
  done = false,
  onDone,
  onEdit,
  onDelete,
}: FollowUpRowProps) {
  const leadName = leadDisplayName(followUp.lead)
  const dateLabel = done && followUp.completedAt
    ? `Completed ${format(new Date(followUp.completedAt), 'MMM d, yyyy · h:mm a')}`
    : format(new Date(followUp.scheduledAt), 'MMM d, yyyy · h:mm a')

  return (
    <div className="bg-bg2 border border-border rounded-xl px-4 sm:px-5 py-4 flex flex-col sm:flex-row items-start gap-4">
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap mb-1">
          <span className="text-sm font-semibold text-ink">{leadName}</span>
          <span className="text-xs text-muted">·</span>
          <span className="text-xs text-muted">{followUp.lead.company}</span>
          {overdue && <Badge variant="danger" label="Overdue" />}
          {done && <Badge variant="success" label="Done" />}
        </div>
        {followUp.note && (
          <p className="text-xs text-muted leading-relaxed line-clamp-2 mb-1.5">{followUp.note}</p>
        )}
        <p className="text-[11px] font-mono text-muted">{dateLabel}</p>
      </div>
      {!done && (
        <div className="flex gap-2 shrink-0 w-full sm:w-auto flex-wrap">
          <Button size="sm" variant="ghost" disabled={loading} onClick={onEdit}>Edit</Button>
          <Button size="sm" loading={loading} onClick={onDone}>
            Mark Done
          </Button>
          <Button size="sm" variant="danger" loading={loading} onClick={onDelete}>
            Delete
          </Button>
        </div>
      )}
    </div>
  )
}
