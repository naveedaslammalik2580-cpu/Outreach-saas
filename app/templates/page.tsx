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
import { useBrands } from '@/lib/context/brand-context'
import { BrandField } from '@/components/brands/BrandField'
import { TemplateSignatureField } from '@/components/templates/TemplateSignatureField'
import { brandDefaultSignature, type TemplateSignatureConfig } from '@/lib/templates/signature'
import toast from 'react-hot-toast'

const COLUMNS: Column<Record<string, unknown>>[] = [
  { key: 'name', header: 'Name' },
  { key: 'subject', header: 'Subject' },
  { key: 'variables', header: 'Variables' },
  { key: 'timesUsed', header: 'Times used' },
  { key: 'createdAt', header: 'Created' },
  { key: 'actions', header: '' },
]

/** Admins see every template in the brand, so they also see who wrote each one. */
const ADMIN_COLUMNS = [
  ...COLUMNS.slice(0, 2),
  { key: 'createdBy', header: 'Created by' },
  ...COLUMNS.slice(2),
]

interface TemplateForm extends TemplateSignatureConfig {
  brandId: string; name: string; subject: string; body: string; variables: string
}

const emptyForm: TemplateForm = { brandId: '', name: '', subject: '', body: '', variables: '', ...brandDefaultSignature }

/** Subject and body are required. Name is optional — it defaults to the subject. */
function validateField(name: string, value: string): string {
  if (name === 'name') return ''
  if (!value.trim()) return 'Required'
  return ''
}

export default function TemplatesPage() {
  const { user, isAdmin } = useAuth()
  const { activeBrand } = useBrands()
  const [page, setPage] = useState(1)
  const [modalOpen, setModalOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [form, setForm] = useState<TemplateForm>(emptyForm)
  const [savedSignature, setSavedSignature] = useState<TemplateSignatureConfig>({ signatureMode: 'NONE', signatureId: null })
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
    toast.remove('template-result')
    setEditingId(null)
    // Preselect whatever brand the top bar is filtered to, when that is a single
    // active brand. On "All Brands" it stays empty and the person picks one.
    const preset = activeBrand && activeBrand.status === 'ACTIVE' ? activeBrand.id : ''
    setForm({ ...emptyForm, brandId: preset })
    setFieldErrors({})
    setModalOpen(true)
  }
  const openEdit = (t: Template) => {
    toast.remove('template-result')
    setEditingId(t.id)
    const signature = { signatureMode: t.signatureMode ?? 'NONE', signatureId: t.signatureId ?? null }
    setSavedSignature(signature)
    setForm({
      brandId: t.brandId ?? '',
      name: t.name, subject: t.subject, body: t.body, variables: t.variables.join(', '),
      ...signature,
    })
    setFieldErrors({})
    setModalOpen(true)
  }

  const handleSave = async () => {
    const newErrors: Record<string, string> = {}
    ;(['subject', 'body'] as const).forEach((f) => {
      const err = validateField(f, form[f])
      if (err) newErrors[f] = err
    })
    if (!editingId && !form.brandId) newErrors.brandId = 'Select a brand.'
    if (Object.keys(newErrors).length > 0) {
      setFieldErrors(newErrors)
      toast.error('Please fix the errors below')
      return
    }

    const variables = form.variables.split(',').map((v) => v.trim()).filter(Boolean)
    // Left blank, the server names the template after its subject.
    const name = form.name.trim()
    const shownName = name || form.subject.trim()
    const signature = { signatureMode: form.signatureMode, signatureId: form.signatureId }
    const signatureChanged = signature.signatureMode !== savedSignature.signatureMode || signature.signatureId !== savedSignature.signatureId
    setSaving(true)

    if (editingId) {
      const { error: err } = await updateTemplate(editingId, {
        name, subject: form.subject, body: form.body, variables,
        ...(signatureChanged ? signature : {}),
      })
      setSaving(false)
      if (err) { toast.error(err); return }
      toast.success(`"${shownName}" template updated`, { id: 'template-result' })
    } else {
      const { error: err } = await createTemplate({
        brandId: form.brandId,
        name, subject: form.subject, body: form.body, variables,
        ...signature,
      })
      setSaving(false)
      if (err) { toast.error(err); return }
      toast.success(`"${shownName}" template created`, { id: 'template-result' })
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
    name: <span className="font-semibold text-ink">{t.name}</span>,
    subject: <span className="text-muted text-xs">{t.subject}</span>,
    variables: t.variables.length > 0
      ? t.variables.map((v) => (
          <span key={v} className="inline-block px-1.5 py-0.5 bg-[rgba(79,142,247,0.1)] text-accent text-[10px] rounded mr-1 font-mono">
            {`{${v}}`}
          </span>
        ))
      : <span className="text-muted text-xs">—</span>,
    createdBy: <span className="text-muted text-xs">{t.createdByName ?? '—'}</span>,
    timesUsed: <span className="text-muted text-xs tabular-nums">{t.timesUsed ?? 0}</span>,
    createdAt: format(new Date(t.createdAt), 'MMM d, yyyy'),
    actions: isAdmin || t.ownerId === user?.id ? (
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

  const field = (k: 'name' | 'subject' | 'body' | 'variables') => ({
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
        actions={<Button onClick={openCreate}>+ New Template</Button>}
      />

      {error && <p className="text-danger text-sm mb-4">Failed to load templates.</p>}

      {!isLoading && !error && tableRows.length === 0 ? (
        <EmptyState
          icon="📝"
          title="No templates yet"
          description="Build a reusable email template to use across your campaigns."
          action={{ label: 'Create Template', onClick: openCreate }}
        />
      ) : (
        <Table columns={isAdmin ? ADMIN_COLUMNS : COLUMNS} data={tableRows} loading={isLoading} emptyMessage="No templates found." />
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
        onClose={() => { if (!saving) { setModalOpen(false); setFieldErrors({}) } }}
        title={editingId ? 'Edit Template' : 'New Template'}
      >
        <div className="space-y-4">
          <BrandField
            noun="template"
            value={form.brandId}
            onChange={(brandId) => {
              setForm((f) => ({ ...f, brandId, ...brandDefaultSignature }))
              setFieldErrors((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => k !== 'brandId')))
            }}
            error={fieldErrors.brandId}
            disabled={Boolean(editingId) || saving}
          />
          <Input label="Name" placeholder="Optional — defaults to the subject" {...field('name')} />
          <Input label="Subject" required {...field('subject')} />
          <div className="flex flex-col gap-1.5">
            <label htmlFor="template-body" className="text-xs font-medium text-muted uppercase tracking-wide">
              Body <span className="text-danger">*</span>
            </label>
            <textarea
              id="template-body"
              value={form.body}
              onChange={(e) => setForm((f) => ({ ...f, body: e.target.value }))}
              onBlur={() => blurField('body', form.body)}
              rows={6}
              placeholder="Hi {firstName}, ..."
              className={`w-full px-3 py-2.5 rounded-lg text-sm bg-bg2 border text-ink placeholder-muted outline-none focus:border-accent resize-y font-mono ${fieldErrors.body ? 'border-danger' : 'border-border'}`}
            />
            {fieldErrors.body && <p className="text-xs text-danger">{fieldErrors.body}</p>}
          </div>
          {modalOpen && <TemplateSignatureField key={`${editingId ?? 'new'}:${form.brandId}`} brandId={form.brandId}
            value={{ signatureMode: form.signatureMode, signatureId: form.signatureId }} disabled={saving}
            onChange={signature => setForm(previous => ({ ...previous, ...signature }))} />}
          <Input
            label="Variables (comma separated)"
            placeholder="firstName, company, role"
            {...field('variables')}
          />
          {(form.subject || form.body) && (
            <section aria-label="Template preview" className="rounded-lg border border-border bg-bg3 p-4">
              <p className="text-xs font-bold uppercase tracking-wider text-muted mb-2">Preview</p>
              <p className="text-sm font-semibold text-ink mb-2">{previewText(form.subject) || 'No subject'}</p>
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
