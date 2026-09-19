'use client'

/**
 * DEPRECATED (Phase 2b). No longer rendered anywhere.
 *
 * Templates no longer select a signature. The send-time choice now comes from
 * the sender account's own selection and then the brand default — see
 * `lib/server/signatureResolution.ts`, `components/signatures/SignatureSelect.tsx`
 * and the pickers on the Brands and Sender Accounts pages.
 *
 * Kept, unreferenced, because `EmailTemplate.signatureMode`/`signatureId` and
 * their API validation are still in place for existing rows and older clients.
 * If template-level selection is ever revived, this is the control it had; if
 * the columns are dropped, delete this file with them. Do not wire it back in
 * without also deciding which of the three settings wins.
 */

import { useId, useState } from 'react'
import useSWR from 'swr'
import { Button } from '@/components/ui/Button'
import { SignaturePreview } from '@/components/signatures/SignaturePreview'
import { apiRequest } from '@/lib/client/api'
import type { SignatureSummary } from '@/lib/signatures/validation'
import type { TemplateSignatureConfig } from '@/lib/templates/signature'

export function TemplateSignatureField({ brandId, value, onChange, disabled }: {
  brandId: string
  value: TemplateSignatureConfig
  onChange: (config: TemplateSignatureConfig) => void
  disabled?: boolean
}) {
  const id = useId()
  const [previewOpen, setPreviewOpen] = useState(false)
  const { data, error, isLoading, isValidating, mutate } = useSWR(
    brandId ? `/api/signatures?brandId=${encodeURIComponent(brandId)}&active=true` : null,
    async (url: string) => {
      const result = await apiRequest<SignatureSummary[]>('GET', url)
      if (result.error) throw new Error(result.error)
      return result.data ?? []
    },
  )
  // Guard against stale data while changing brands as well as filtering server-side.
  const signatures = (data ?? []).filter(signature => signature.brandId === brandId && signature.isActive)
  const selected = value.signatureMode === 'SPECIFIC'
    ? signatures.find(signature => signature.id === value.signatureId)
    : value.signatureMode === 'BRAND_DEFAULT' ? signatures.find(signature => signature.isBrandDefault) : undefined
  const unavailable = value.signatureMode === 'SPECIFIC' && !selected
  const selection = value.signatureMode === 'SPECIFIC' ? value.signatureId ?? '' : value.signatureMode

  return <div className="space-y-2">
    <label htmlFor={id} className="block text-xs font-medium text-muted uppercase tracking-wide">Signature</label>
    <select id={id} value={selection} disabled={disabled || !brandId} aria-describedby={`${id}-help`}
      className="w-full px-3 py-2.5 rounded-lg text-sm bg-bg3 text-ink border border-border outline-none focus:border-accent disabled:opacity-50"
      onChange={event => {
        const next = event.target.value
        onChange(next === 'NONE' || next === 'BRAND_DEFAULT'
          ? { signatureMode: next, signatureId: null }
          : { signatureMode: 'SPECIFIC', signatureId: next })
        setPreviewOpen(false)
      }}>
      <option value="NONE">No Signature</option>
      <option value="BRAND_DEFAULT">Use Brand Default</option>
      {unavailable && <option value={selection} disabled>{isLoading ? 'Loading saved signature…' : 'Saved signature unavailable'}</option>}
      {signatures.length > 0 && <optgroup label="Active signatures">
        {signatures.map(signature => <option key={signature.id} value={signature.id}>{signature.name}</option>)}
      </optgroup>}
    </select>
    <p id={`${id}-help`} className="text-xs text-muted">
      {!brandId ? 'Select a brand to choose its signature.' : isLoading ? 'Loading signatures…' :
        unavailable && !error ? 'The saved signature is inactive or unavailable. Its setting is retained until you choose another option.' :
          'Brand Default follows the current active default for this brand.'}
    </p>
    {error && <p role="alert" className="text-xs text-danger">Could not load signatures. <button type="button" className="underline" onClick={() => void mutate()}>Retry</button></p>}
    <Button variant="secondary" size="sm" disabled={disabled} onClick={() => { setPreviewOpen(true); if (brandId) void mutate() }}>Preview Signature</Button>
    {previewOpen && <section aria-label="Signature preview" className="rounded-lg border border-border bg-bg3 p-4">
      <p className="text-xs font-bold uppercase tracking-wider text-muted mb-3">Signature preview</p>
      {value.signatureMode === 'NONE' ? <p className="text-sm text-muted">No signature selected</p> :
        !brandId ? <p className="text-sm text-muted">Select a brand to preview its signature.</p> :
          isLoading || isValidating ? <p className="text-sm text-muted" role="status">Loading signature…</p> :
            error ? <p className="text-sm text-danger">Signature preview is unavailable. Retry loading signatures.</p> :
              selected ? <SignaturePreview signature={selected} /> :
                <p className="text-sm text-muted">{value.signatureMode === 'BRAND_DEFAULT' ? 'No default signature configured for this brand.' : 'The saved signature is inactive or unavailable.'}</p>}
    </section>}
  </div>
}
