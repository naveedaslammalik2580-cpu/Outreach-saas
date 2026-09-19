'use client'

import { useEffect, useState } from 'react'
import useSWR from 'swr'
import toast from 'react-hot-toast'
import { DashboardLayout } from '@/components/layout/DashboardLayout'
import { PageHeader } from '@/components/ui/PageHeader'
import { Table, type Column } from '@/components/ui/Table'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Badge } from '@/components/ui/Badge'
import { Modal } from '@/components/ui/Modal'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { BrandField } from '@/components/brands/BrandField'
import { useBrands } from '@/lib/context/brand-context'
import { apiRequest } from '@/lib/client/api'
import { BANNER_MAX_BYTES, BANNER_TYPES, isSignatureUrl, signaturePreviewUrl, signatureSchema, type SignatureSummary } from '@/lib/signatures/validation'

const emptyForm = {
  brandId: '', name: '', bannerAltText: '', bannerLink: '', websiteUrl: '',
  linkedinUrl: '', facebookUrl: '', instagramUrl: '', xUrl: '',
  showSocialLinks: true, isBrandDefault: false, isActive: true,
}
const linkFields = [
  ['bannerLink', 'Whole Banner Link'], ['websiteUrl', 'Website URL'],
  ['linkedinUrl', 'LinkedIn URL'], ['facebookUrl', 'Facebook URL'],
  ['instagramUrl', 'Instagram URL'], ['xUrl', 'X URL'],
] as const
const socialFields = [
  ['websiteUrl', 'Website'], ['linkedinUrl', 'LinkedIn'], ['facebookUrl', 'Facebook'],
  ['instagramUrl', 'Instagram'], ['xUrl', 'X'],
] as const

export default function SignaturesPage() {
  const { brands, selectedId, ready } = useBrands()
  const key = `/api/signatures?brandId=${encodeURIComponent(selectedId)}`
  const { data, error, isLoading, mutate } = useSWR(ready ? key : null, async (url: string) => {
    const result = await apiRequest<SignatureSummary[]>('GET', url)
    if (result.error) throw new Error(result.error)
    return result.data ?? []
  })
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<SignatureSummary | null>(null)
  const [form, setForm] = useState(emptyForm)
  const [file, setFile] = useState<File | null>(null)
  const [localPreview, setLocalPreview] = useState('')
  const [removed, setRemoved] = useState(false)
  const [fileKey, setFileKey] = useState(0)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')
  const [deleting, setDeleting] = useState<SignatureSummary | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)

  useEffect(() => {
    if (!file) { setLocalPreview(''); return }
    const url = URL.createObjectURL(file)
    setLocalPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [file])

  const preview = file ? localPreview : removed ? '' : editing ? signaturePreviewUrl(editing.bannerImageUrl) : ''
  const change = (key: keyof typeof emptyForm, value: string | boolean) => setForm(previous => ({ ...previous, [key]: value }))
  const start = (signature: SignatureSummary | null) => {
    // A previous success toast must not cover the mobile form's action buttons.
    toast.remove('signature-result')
    setEditing(signature)
    setForm(signature ? {
      brandId: signature.brandId, name: signature.name, bannerAltText: signature.bannerAltText,
      bannerLink: signature.bannerLink ?? '', websiteUrl: signature.websiteUrl ?? '',
      linkedinUrl: signature.linkedinUrl ?? '', facebookUrl: signature.facebookUrl ?? '',
      instagramUrl: signature.instagramUrl ?? '', xUrl: signature.xUrl ?? '',
      showSocialLinks: signature.showSocialLinks, isBrandDefault: signature.isBrandDefault, isActive: signature.isActive,
    } : { ...emptyForm, brandId: brands.find(b => b.id === selectedId && b.status === 'ACTIVE')?.id ?? '' })
    setFile(null); setRemoved(false); setFileKey(value => value + 1); setFormError(''); setOpen(true)
  }
  const close = () => { if (!saving) { setOpen(false); setFile(null) } }

  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    const parsed = signatureSchema.safeParse(form)
    if (!parsed.success) return setFormError(parsed.error.errors[0]?.message ?? 'Check the signature fields.')
    if (!file && (!editing || removed)) return setFormError('Upload a banner image before saving.')
    setSaving(true); setFormError('')
    const body = new FormData()
    body.set('metadata', JSON.stringify(parsed.data))
    if (file) body.set('banner', file)
    const result = await apiRequest(editing ? 'PATCH' : 'POST', editing ? `/api/signatures/${editing.id}` : '/api/signatures', body)
    setSaving(false)
    if (result.error) return setFormError(result.error)
    setOpen(false); setFile(null)
    toast.success('Signature saved', { id: 'signature-result' })
    await mutate()
  }

  const remove = async () => {
    if (!deleting || deleteBusy) return
    setDeleteBusy(true)
    const result = await apiRequest('DELETE', `/api/signatures/${deleting.id}`)
    setDeleteBusy(false)
    if (result.error) return void toast.error(result.error)
    setDeleting(null)
    toast.success('Signature deleted', { id: 'signature-result' })
    await mutate()
  }

  const columns: Column<SignatureSummary>[] = [
    { key: 'name', header: 'Signature name', render: row => <span className="flex items-center gap-2">{row.name}{row.isBrandDefault && <Badge variant="info" label="Default" />}</span> },
    { key: 'brand', header: 'Brand', render: row => <span>{row.brand.name}{row.brand.status === 'ARCHIVED' && ' (archived)'}</span> },
    { key: 'bannerImageUrl', header: 'Banner', render: row => (
      // Original uploaded image: do not crop or transform the banner.
      // eslint-disable-next-line @next/next/no-img-element
      <img src={signaturePreviewUrl(row.bannerImageUrl)} alt={row.bannerAltText} className="max-h-16 max-w-[180px] object-contain" loading="lazy" />
    ) },
    { key: 'isActive', header: 'Status', render: row => <Badge variant={row.isActive ? 'success' : 'neutral'} label={row.isActive ? 'Active' : 'Inactive'} /> },
    { key: 'actions', header: '', render: row => <div className="flex gap-2">
      <Button variant="secondary" size="sm" disabled={row.brand.status === 'ARCHIVED'} onClick={() => start(row)}>Edit</Button>
      <Button variant="danger" size="sm" onClick={() => setDeleting(row)}>Delete</Button>
    </div> },
  ]

  // Preview links only accept web URLs, even before form validation on Save.
  const banner = preview ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={preview} alt={form.bannerAltText} className="max-w-full max-h-64 object-contain" />
  ) : <p className="text-sm text-muted">Upload your existing banner to preview it here.</p>

  return <DashboardLayout title="Email Signatures">
    <PageHeader title="Email Signatures" subtitle="Manage reusable signature banners for your brands. Use the brand selector above to filter."
      actions={<Button onClick={() => start(null)} disabled={!brands.some(b => b.status === 'ACTIVE')}>Add Signature</Button>} />
    {error ? <div role="alert" className="text-sm text-danger mb-4">Could not load signatures. <Button variant="secondary" size="sm" onClick={() => void mutate()}>Retry</Button></div> :
      <Table columns={columns} data={data ?? []} loading={isLoading} emptyMessage="No signatures yet for this brand selection." />}

    <Modal isOpen={open} onClose={close} title={editing ? 'Edit Signature' : 'Add Signature'} size="lg">
      <form onSubmit={save} className="space-y-5">
        <fieldset disabled={saving} className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <BrandField value={form.brandId} onChange={value => change('brandId', value)} disabled={Boolean(editing)} noun="signature" />
            <Input label="Signature Name" required value={form.name} onChange={value => change('name', value)} />
          </div>
          <div className="space-y-2">
            <label htmlFor="signature-banner" className="block text-xs font-medium text-muted uppercase tracking-wide">Banner Image <span className="text-danger">*</span></label>
            <input key={fileKey} id="signature-banner" type="file" accept="image/png,image/jpeg,image/webp" className="block w-full text-sm text-ink"
              aria-describedby="signature-banner-help" onChange={event => {
                const selected = event.target.files?.[0]
                if (!selected) return
                if (!BANNER_TYPES.some(type => type === selected.type) || selected.size === 0 || selected.size > BANNER_MAX_BYTES) {
                  event.target.value = ''; setFormError('Upload a PNG, JPG, or WebP image no larger than 2 MB.'); return
                }
                setFile(selected); setRemoved(false); setFormError('')
              }} />
            <p id="signature-banner-help" className="text-xs text-muted">Upload an existing PNG, JPG, or WebP banner, up to 2 MB. Your image is saved unchanged.</p>
            {preview && <Button size="sm" variant="ghost" onClick={() => { setFile(null); setRemoved(true); setFileKey(value => value + 1) }}>Remove image</Button>}
            {removed && <p className="text-xs text-muted">A banner is required. Upload a replacement before saving, or Cancel to keep the saved image.</p>}
          </div>
          <Input label="Banner Alt Text" placeholder="Example: Pentium Solutions" value={form.bannerAltText} onChange={value => change('bannerAltText', value)} />
          <div className="grid gap-4 sm:grid-cols-2">
            {linkFields.map(([key, label]) => <Input key={key} label={label} type="url" placeholder="Optional" value={form[key]} onChange={value => change(key, value)} />)}
          </div>
          <div className="flex flex-wrap gap-5">
            {([['showSocialLinks', 'Show Social Links'], ['isBrandDefault', 'Make Brand Default'], ['isActive', 'Active']] as const).map(([key, label]) =>
              <label key={key} className="flex items-center gap-2 text-sm text-ink"><input type="checkbox" role="switch" checked={form[key]} onChange={event => change(key, event.target.checked)} />{label}</label>)}
          </div>
        </fieldset>
        <section aria-label="Signature preview" className="rounded-card border border-border bg-bg3 p-4 space-y-3">
          <h3 className="text-sm font-semibold text-ink">Signature preview</h3>
          {form.name && <p className="text-xs text-muted break-words">{form.name}</p>}
          {isSignatureUrl(form.bannerLink) ? <a href={form.bannerLink} target="_blank" rel="noopener noreferrer">{banner}</a> : banner}
          {form.showSocialLinks && <div className="flex flex-wrap gap-3 text-sm">
            {socialFields.map(([key, label]) => isSignatureUrl(form[key]) && <a key={key} href={form[key]} target="_blank" rel="noopener noreferrer" className="text-accent underline">{label}</a>)}
          </div>}
        </section>
        {formError && <p role="alert" className="text-sm text-danger">{formError}</p>}
        <div className="flex justify-end gap-3">
          <Button variant="secondary" disabled={saving} onClick={close}>Cancel</Button>
          <Button type="submit" loading={saving}>Save</Button>
        </div>
      </form>
    </Modal>
    <ConfirmDialog isOpen={Boolean(deleting)} onClose={() => { if (!deleteBusy) setDeleting(null) }} onConfirm={() => void remove()}
      title="Delete signature?" loading={deleteBusy}
      message={`Delete “${deleting?.name ?? ''}” and its banner permanently?${deleting?.isBrandDefault ? ' This brand will have no default signature until you choose another.' : ''}`} />
  </DashboardLayout>
}
