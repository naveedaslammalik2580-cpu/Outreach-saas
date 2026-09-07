'use client'

import { useState } from 'react'
import useSWR from 'swr'
import { format } from 'date-fns'
import { DashboardLayout } from '@/components/layout/DashboardLayout'
import { PageHeader } from '@/components/ui/PageHeader'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Table, type Column } from '@/components/ui/Table'
import { Pagination } from '@/components/ui/Pagination'
import { Modal } from '@/components/ui/Modal'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { EmptyState } from '@/components/ui/EmptyState'
import {
  listTemplates,
  createTemplate,
  updateTemplate,
  deleteTemplate,
  type Template,
} from '@/lib/client/templates'
import { useAuth } from '@/lib/context/auth-context'
import toast from 'react-hot-toast'

const COLUMNS: Column<Record<string, unknown>>[] = [
  { key: 'name', header: 'Name' },
  { key: 'subject', header: 'Subject' },
  { key: 'variables', header: 'Variables' },
  { key: 'createdAt', header: 'Created' },
  { key: 'actions', header: '' },
]

interface TemplateForm {
  name: string; subject: string; body: string; variables: string
}

const emptyForm: TemplateForm = { name: '', subject: '', body: '', variables: '' }

function validateField(_name: string, value: string): string {
  if (!value.trim()) return 'Required'
  return ''
}

export default function TemplatesPage() {
  const { isAdmin } = useAuth()
  const [page, setPage] = useState(1)
  const [modalOpen, setModalOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [form, setForm] = useState<TemplateForm>(emptyForm)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [confirmState, setConfirmState] = useState<{ open: boolean; id: string | null; loading: boolean }>({
    open: false, id: null, loading: false,
  })

  const { data, error, isLoading, mutate } = useSWR(['templates', page], () => listTemplates(page))

  const blurField = (name: string, value: string) => {
    const err = validateField(name, value)
    setFieldErrors((prev) =>
      err ? { ...prev, [name]: err } : Object.fromEntries(Object.entries(prev).filter(([k]) => k !== name)),
    )
  }

  const openCreate = () => {
    setEditingId(null)
    setForm(emptyForm)
    setFieldErrors({})
    setModalOpen(true)
  }
  const openEdit = (t: Template) => {
    setEditingId(t.id)
    setForm({ name: t.name, subject: t.subject, body: t.body, variables: t.variables.join(', ') })
    setFieldErrors({})
    setModalOpen(true)
  }

  const handleSave = async () => {
    const newErrors: Record<string, string> = {}
    ;(['name', 'subject', 'body'] as const).forEach((f) => {
      const err = validateField(f, form[f])
      if (err) newErrors[f] = err
    })
    if (Object.keys(newErrors).length > 0) {
      setFieldErrors(newErrors)
      toast.error('Please fix the errors below')
      return
    }

    const variables = form.variables.split(',').map((v) => v.trim()).filter(Boolean)
    setSaving(true)

    if (editingId) {
      const { error: err } = await updateTemplate(editingId, {
        name: form.name, subject: form.subject, body: form.body, variables,
      })
      setSaving(false)
      if (err) { toast.error(err); return }
      toast.success(`"${form.name}" template updated`)
    } else {
      const { error: err } = await createTemplate({
        name: form.name, subject: form.subject, body: form.body, variables,
      })
      setSaving(false)
      if (err) { toast.error(err); return }
      toast.success(`"${form.name}" template created`)
    }

    setModalOpen(false)
    setForm(emptyForm)
    setFieldErrors({})
    void mutate()
  }

  const handleConfirmDelete = async () => {
    if (!confirmState.id) return
    setConfirmState((s) => ({ ...s, loading: true }))
    const { error: err } = await deleteTemplate(confirmState.id)
    if (err) {
      toast.error(err)
      setConfirmState({ open: false, id: null, loading: false })
      return
    }
    toast.success('Template deleted')
    setConfirmState({ open: false, id: null, loading: false })
    void mutate()
  }

  const tableRows = (data?.data?.items ?? []).map((t) => ({
    id: t.id,
    name: <span className="font-semibold text-[#f0f0f8]">{t.name}</span>,
    subject: <span className="text-muted text-xs">{t.subject}</span>,
    variables: t.variables.length > 0
      ? t.variables.map((v) => (
          <span key={v} className="inline-block px-1.5 py-0.5 bg-[rgba(79,142,247,0.1)] text-accent text-[10px] rounded mr-1 font-mono">
            {`{${v}}`}
          </span>
        ))
      : <span className="text-muted text-xs">—</span>,
    createdAt: format(new Date(t.createdAt), 'MMM d, yyyy'),
    actions: isAdmin ? (
      <div className="flex gap-2 justify-end" onClick={(e) => e.stopPropagation()}>
        <Button variant="ghost" size="sm" onClick={() => openEdit(t)}>Edit</Button>
        <Button
          variant="danger"
          size="sm"
          onClick={() => setConfirmState({ open: true, id: t.id, loading: false })}
        >
          Delete
        </Button>
      </div>
    ) : null,
    _raw: t,
  })) as Record<string, unknown>[]

  const field = (k: keyof TemplateForm) => ({
    value: form[k],
    onChange: (v: string) => setForm((f) => ({ ...f, [k]: v })),
    onBlur: () => blurField(k, form[k]),
    error: fieldErrors[k],
  })

  return (
    <DashboardLayout title="Templates">
      <PageHeader
        title="Templates"
        subtitle={`${data?.data?.pagination?.total ?? 0} templates`}
        actions={isAdmin ? <Button onClick={openCreate}>+ New Template</Button> : undefined}
      />

      {error && <p className="text-danger text-sm mb-4">Failed to load templates.</p>}

      {!isLoading && !error && tableRows.length === 0 ? (
        <EmptyState
          icon="📝"
          title="No templates yet"
          description="Build a reusable email template to use across your campaigns."
          action={isAdmin ? { label: '+ New Template', onClick: openCreate } : undefined}
        />
      ) : (
        <Table columns={COLUMNS} data={tableRows} loading={isLoading} emptyMessage="No templates found." />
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
        title={editingId ? 'Edit Template' : 'New Template'}
      >
        <div className="space-y-4">
          <Input label="Name" required {...field('name')} />
          <Input label="Subject" required {...field('subject')} />
          <div className="flex flex-col gap-1.5">
            <label htmlFor="template-body" className="text-xs font-bold text-muted uppercase tracking-wider">
              Body <span className="text-danger">*</span>
            </label>
            <textarea
              id="template-body"
              value={form.body}
              onChange={(e) => setForm((f) => ({ ...f, body: e.target.value }))}
              onBlur={() => blurField('body', form.body)}
              rows={6}
              placeholder="Hi {firstName}, ..."
              className={`w-full px-3 py-2.5 rounded-lg text-sm bg-[#18181f] border text-[#f0f0f8] placeholder-muted outline-none focus:border-accent resize-y font-mono ${fieldErrors.body ? 'border-danger' : 'border-[rgba(255,255,255,0.07)]'}`}
            />
            {fieldErrors.body && <p className="text-xs text-danger">{fieldErrors.body}</p>}
          </div>
          <Input
            label="Variables (comma separated)"
            placeholder="firstName, company, role"
            {...field('variables')}
          />
          {(form.subject || form.body) && (
            <section aria-label="Template preview" className="rounded-lg border border-[rgba(255,255,255,0.08)] bg-[#0d0d14] p-4">
              <p className="text-xs font-bold uppercase tracking-wider text-muted mb-2">Preview</p>
              <p className="text-sm font-semibold text-[#f0f0f8] mb-2">{previewText(form.subject) || 'No subject'}</p>
              <p className="text-sm text-muted whitespace-pre-wrap leading-relaxed">{previewText(form.body) || 'No message body'}</p>
            </section>
          )}
          <div className="flex gap-3 pt-2">
            <Button variant="ghost" disabled={saving} onClick={() => { setModalOpen(false); setFieldErrors({}) }} className="flex-1">
              Cancel
            </Button>
            <Button loading={saving} onClick={() => void handleSave()} className="flex-1">
              {editingId ? 'Update' : 'Create'}
            </Button>
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        isOpen={confirmState.open}
        onClose={() => setConfirmState({ open: false, id: null, loading: false })}
        onConfirm={() => void handleConfirmDelete()}
        loading={confirmState.loading}
        title="Delete template?"
        message="This will permanently delete the template. Any campaigns using it will be unaffected."
        confirmLabel="Delete Template"
      />
    </DashboardLayout>
  )
}

function previewText(value: string): string {
  const samples: Record<string, string> = {
    firstName: 'Alex', lastName: 'Morgan', company: 'Northstar Labs', role: 'Growth Lead',
  }
  return value.replace(/\{\{?\s*([\w]+)\s*\}?\}/g, (_match, key: string) => samples[key] ?? `[${key}]`)
}
