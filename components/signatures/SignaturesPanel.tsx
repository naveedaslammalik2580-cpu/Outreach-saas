'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import useSWR from 'swr'
import toast from 'react-hot-toast'
import { useTabActions } from '@/components/ui/TabLayout'
import { Table, type Column } from '@/components/ui/Table'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Badge } from '@/components/ui/Badge'
import { Modal } from '@/components/ui/Modal'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { BrandField } from '@/components/brands/BrandField'
import { useBrands } from '@/lib/context/brand-context'
import { apiRequest } from '@/lib/client/api'
import {
  BANNER_MAX_BYTES, BANNER_TYPES, hotspotLinkField, isSignatureUrl, isValidSocialUrl,
  signaturePreviewUrl, signatureSchema, type Hotspot, type SignatureSummary,
} from '@/lib/templates/signatureValidation'
import { HotspotEditor } from './HotspotEditor'

const emptyForm = {
  brandId: '', name: '', bannerAltText: '', bannerLink: '', websiteUrl: '',
  linkedinUrl: '', facebookUrl: '', instagramUrl: '', xUrl: '', youtubeUrl: '',
  showSocialLinks: true, isBrandDefault: false, isActive: true,
}
const linkFields = [
  ['bannerLink', 'Whole Banner Link'], ['websiteUrl', 'Website URL'],
  ['linkedinUrl', 'LinkedIn URL'], ['facebookUrl', 'Facebook URL'],
  ['instagramUrl', 'Instagram URL'], ['xUrl', 'X URL'], ['youtubeUrl', 'YouTube URL'],
] as const

/** Debounced preview fetch. Rate-limited by the server, but this keeps the
 * client from firing on every keystroke. */
function usePreview(enabled: boolean, formValue: Record<string, unknown>, hotspots: Hotspot[], file: File | null, editingId: string | null) {
  const [state, setState] = useState<{ html: string; text: string; warnings: string[]; overSizeBudget: boolean; byteSize: number; error?: string }>({ html: '', text: '', warnings: [], overSizeBudget: false, byteSize: 0 })
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    const timer = setTimeout(async () => {
      setLoading(true)
      try {
        const body = new FormData()
        body.set('metadata', JSON.stringify({ ...formValue, hotspots }))
        if (file) body.set('banner', file)
        const url = '/api/signatures/preview' + (editingId ? `?id=${encodeURIComponent(editingId)}` : '')
        const result = await apiRequest<typeof state>('POST', url, body)
        if (cancelled) return
        if (result.error) setState({ html: '', text: '', warnings: [], overSizeBudget: false, byteSize: 0, error: result.error })
        else if (result.data) setState({ ...result.data, error: undefined })
      } finally { if (!cancelled) setLoading(false) }
    }, 350)
    return () => { cancelled = true; clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, JSON.stringify(formValue), JSON.stringify(hotspots), file, editingId])
  return { ...state, loading }
}

export function SignaturesPanel() {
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
  const [hotspots, setHotspots] = useState<Hotspot[]>([])
  const [file, setFile] = useState<File | null>(null)
  const [imageDims, setImageDims] = useState<{ w: number; h: number } | null>(null)
  const [localPreview, setLocalPreview] = useState('')
  const [removed, setRemoved] = useState(false)
  const [fileKey, setFileKey] = useState(0)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')
  const [deleting, setDeleting] = useState<SignatureSummary | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)

  useEffect(() => {
    if (!localPreview) return
    const img = new Image()
    img.onload = () => setImageDims({ w: img.naturalWidth, h: img.naturalHeight })
    img.src = localPreview
    return () => {
      img.onload = null
      URL.revokeObjectURL(localPreview)
    }
  }, [localPreview])

  useEffect(() => {
    // When editing an existing signature without changing the banner, load the
    // original image's dimensions from the saved preview URL.
    if (file || !editing) return
    const img = new Image()
    img.onload = () => setImageDims({ w: img.naturalWidth, h: img.naturalHeight })
    img.src = signaturePreviewUrl(editing.bannerImageUrl)
    return () => { img.onload = null }
  }, [editing, file])

  const preview = file ? localPreview : removed ? '' : editing ? signaturePreviewUrl(editing.bannerImageUrl) : ''
  const change = (fieldKey: keyof typeof emptyForm, value: string | boolean) => setForm(previous => ({ ...previous, [fieldKey]: value }))

  const start = useCallback((signature: SignatureSummary | null) => {
    toast.remove('signature-result')
    setEditing(signature)
    setForm(signature ? {
      brandId: signature.brandId, name: signature.name, bannerAltText: signature.bannerAltText,
      bannerLink: signature.bannerLink ?? '', websiteUrl: signature.websiteUrl ?? '',
      linkedinUrl: signature.linkedinUrl ?? '', facebookUrl: signature.facebookUrl ?? '',
      instagramUrl: signature.instagramUrl ?? '', xUrl: signature.xUrl ?? '',
      youtubeUrl: signature.youtubeUrl ?? '',
      showSocialLinks: signature.showSocialLinks, isBrandDefault: signature.isBrandDefault, isActive: signature.isActive,
    } : { ...emptyForm, brandId: brands.find(b => b.id === selectedId && b.status === 'ACTIVE')?.id ?? '' })
    setHotspots((signature?.hotspots ?? []) as Hotspot[])
    setFile(null); setLocalPreview(''); setImageDims(null); setRemoved(false); setFileKey(value => value + 1); setFormError(''); setOpen(true)
  }, [brands, selectedId])

  // The button lives at the right end of the tabs row, not in its own row.
  const addSignatureButton = useMemo(
    () => <Button onClick={() => start(null)} disabled={!brands.some(b => b.status === 'ACTIVE')}>Add Signature</Button>,
    [brands, start],
  )
  useTabActions(addSignatureButton)

  const close = () => { if (!saving) { setOpen(false); setFile(null); setLocalPreview(''); setHotspots([]); setImageDims(null) } }

  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    const parsed = signatureSchema.safeParse({ ...form, hotspots })
    if (!parsed.success) return setFormError(parsed.error.issues[0]?.message ?? 'Check the signature fields.')
    if (!file && (!editing || removed)) return setFormError('Upload a banner image before saving.')
    setSaving(true); setFormError('')
    const body = new FormData()
    body.set('metadata', JSON.stringify(parsed.data))
    if (file) body.set('banner', file)
    const result = await apiRequest(editing ? 'PATCH' : 'POST', editing ? `/api/signatures/${editing.id}` : '/api/signatures', body)
    setSaving(false)
    if (result.error) return setFormError(result.error)
    setOpen(false); setFile(null); setLocalPreview(''); setHotspots([]); setImageDims(null)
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

  const previewEnabled = open && Boolean(preview) && Boolean(imageDims)
  const previewResult = usePreview(previewEnabled, form, hotspots, file, editing?.id ?? null)

  const clientWarnings = useMemo(() => {
    const out: string[] = []
    if (hotspots.length > 0 && form.bannerLink) {
      out.push('Whole Banner Link is ignored while hotspots are defined.')
    }
    for (const h of hotspots) {
      const url = form[hotspotLinkField(h.kind) as keyof typeof form]
      if (!url || typeof url !== 'string') out.push(`The ${h.kind} area has no link and will not be clickable.`)
      else if (!isValidSocialUrl(h.kind, url)) out.push(`The ${h.kind} URL is not a valid ${h.kind} link.`)
    }
    return out
  }, [hotspots, form])
  const warnings = [...clientWarnings, ...previewResult.warnings]

  const columns: Column<SignatureSummary>[] = [
    { key: 'name', header: 'Signature name', render: row => <span className="flex items-center gap-2">{row.name}{row.isBrandDefault && <Badge variant="info" label="Default" />}{row.hotspots?.length ? <Badge variant="success" label={`${row.hotspots.length} link${row.hotspots.length === 1 ? '' : 's'}`} /> : null}</span> },
    { key: 'brand', header: 'Brand', render: row => <span>{row.brand.name}{row.brand.status === 'ARCHIVED' && ' (archived)'}</span> },
    { key: 'bannerImageUrl', header: 'Banner', render: row => (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={signaturePreviewUrl(row.bannerImageUrl)} alt={row.bannerAltText} className="max-h-16 max-w-[180px] object-contain" loading="lazy" />
    ) },
    { key: 'isActive', header: 'Status', render: row => <Badge variant={row.isActive ? 'success' : 'neutral'} label={row.isActive ? 'Active' : 'Inactive'} /> },
    { key: 'actions', header: '', render: row => <div className="flex gap-2">
      <Button variant="secondary" size="sm" disabled={row.brand.status === 'ARCHIVED'} onClick={() => start(row)}>Edit</Button>
      <Button variant="danger" size="sm" onClick={() => setDeleting(row)}>Delete</Button>
    </div> },
  ]

  return <>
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
                setImageDims(null); setLocalPreview(URL.createObjectURL(selected)); setFile(selected); setRemoved(false); setHotspots([]); setFormError('')
              }} />
            <p id="signature-banner-help" className="text-xs text-muted">Upload an existing PNG, JPG, or WebP banner, up to 2 MB. Your image is saved unchanged.</p>
            {preview && <Button size="sm" variant="ghost" onClick={() => { setFile(null); setLocalPreview(''); setRemoved(true); setHotspots([]); setFileKey(value => value + 1) }}>Remove image</Button>}
            {removed && <p className="text-xs text-muted">A banner is required. Upload a replacement before saving, or Cancel to keep the saved image.</p>}
          </div>

          {preview && imageDims && (
            <details open className="rounded-card border border-border bg-bg2 p-3">
              <summary className="cursor-pointer text-sm font-semibold">Clickable areas ({hotspots.length})</summary>
              <p className="text-xs text-muted mt-2">
                Draw a box over each icon, logo, or website area you want clickable. Boxes cannot overlap.
                When any clickable area is set, the whole-banner link and the text social row are turned off.
              </p>
              <div className="mt-3">
                <HotspotEditor
                  imageSrc={preview}
                  originalWidth={imageDims.w}
                  originalHeight={imageDims.h}
                  hotspots={hotspots}
                  onChange={setHotspots}
                  warnings={warnings}
                />
              </div>
            </details>
          )}

          <Input label="Banner Alt Text" placeholder="Example: Pentium Solutions" value={form.bannerAltText} onChange={value => change('bannerAltText', value)} />
          <div className="grid gap-4 sm:grid-cols-2">
            {linkFields.map(([fieldKey, label]) => <Input key={fieldKey} label={label} type="url"
              placeholder={fieldKey === 'bannerLink' && hotspots.length > 0 ? 'Ignored while hotspots are defined' : 'Optional'}
              disabled={fieldKey === 'bannerLink' && hotspots.length > 0}
              value={form[fieldKey]} onChange={value => change(fieldKey, value)} />)}
          </div>
          <div className="flex flex-wrap gap-5">
            {([['showSocialLinks', 'Show Social Links'], ['isBrandDefault', 'Make Brand Default'], ['isActive', 'Active']] as const).map(([fieldKey, label]) =>
              <label key={fieldKey} className="flex items-center gap-2 text-sm text-ink">
                <input type="checkbox" role="switch" disabled={fieldKey === 'showSocialLinks' && hotspots.length > 0} checked={form[fieldKey]} onChange={event => change(fieldKey, event.target.checked)} />
                {label}{fieldKey === 'showSocialLinks' && hotspots.length > 0 && <span className="text-xs text-muted">(hotspots override)</span>}
              </label>)}
          </div>
        </fieldset>

        <section aria-label="Signature preview" className="rounded-card border border-border bg-bg3 p-4 space-y-3">
          <h3 className="text-sm font-semibold text-ink">Signature preview {previewResult.loading && <span className="text-xs text-muted font-normal">(updating…)</span>}</h3>
          {form.name && <p className="text-xs text-muted break-words">{form.name}</p>}
          {previewResult.error && <p role="alert" className="text-sm text-danger">{previewResult.error}</p>}
          {hotspots.length > 0 && previewResult.html ? (
            <iframe title="Signature preview"
              sandbox=""
              srcDoc={`<!doctype html><html><body style="margin:0;font-family:Arial,sans-serif">${previewResult.html}</body></html>`}
              style={{ width: '100%', minHeight: 260, border: '1px solid #e5e7eb', background: '#fff' }} />
          ) : preview ? (
            // Legacy path: quick client-side preview so the modal still shows
            // something before the debounce fires.
            <>
              {isSignatureUrl(form.bannerLink) ? <a href={form.bannerLink} target="_blank" rel="noopener noreferrer">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={preview} alt={form.bannerAltText} className="max-w-full max-h-64 object-contain" />
              </a> : <>{/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={preview} alt={form.bannerAltText} className="max-w-full max-h-64 object-contain" /></>}
            </>
          ) : <p className="text-sm text-muted">Upload your existing banner to preview it here.</p>}
          {previewResult.byteSize > 0 && (
            <p className={`text-xs ${previewResult.overSizeBudget ? 'text-warning' : 'text-muted'}`}>
              Sliced total: {(previewResult.byteSize / 1024).toFixed(1)} KB{previewResult.overSizeBudget && ' — larger than the 120 KB target. Considering a smaller banner or fewer hotspots.'}
            </p>
          )}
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
  </>
}
