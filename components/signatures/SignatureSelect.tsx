'use client'

import { useId } from 'react'
import useSWR from 'swr'
import { apiRequest } from '@/lib/client/api'
import type { SignatureSummary } from '@/lib/templates/signatureValidation'

/**
 * The active signatures of one brand.
 *
 * Keyed on the brand so switching brands refetches rather than showing the
 * previous brand's list, and filtered again on arrival: the server already
 * scopes by brand, but a response that is still in flight when the brand
 * changes must never be rendered as if it belonged to the new one.
 */
export function useActiveSignatures(brandId: string | null | undefined) {
  const { data, error, isLoading, mutate } = useSWR(
    brandId ? `/api/signatures?brandId=${encodeURIComponent(brandId)}&active=true` : null,
    async (url: string) => {
      const result = await apiRequest<SignatureSummary[]>('GET', url)
      if (result.error) throw new Error(result.error)
      return result.data ?? []
    },
  )
  return {
    signatures: (data ?? []).filter((signature) => signature.brandId === brandId && signature.isActive),
    error,
    isLoading,
    mutate,
  }
}

/**
 * A signature picker for a brand default or a sender override.
 *
 * `value` is the selected signature id, or null for the fallback option, whose
 * wording differs between the two callers: a brand with no default sends no
 * signature, while a sender with no override follows its brand. `noneLabel`
 * carries that difference rather than a boolean flag.
 *
 * A saved id that is no longer in the active list is still shown, as a disabled
 * option, so a deactivated signature reads as a stale selection to be changed
 * rather than silently appearing as though nothing were set.
 */
export function SignatureSelect({
  label,
  brandId,
  value,
  onChange,
  noneLabel,
  help,
  disabled,
}: {
  label: string
  brandId: string | null | undefined
  value: string | null
  onChange: (signatureId: string | null) => void
  noneLabel: string
  help?: string
  disabled?: boolean
}) {
  const id = useId()
  const { signatures, error, isLoading, mutate } = useActiveSignatures(brandId)
  const stale = Boolean(value) && !signatures.some((signature) => signature.id === value)

  return (
    <div className="space-y-2">
      <label htmlFor={id} className="block text-xs font-medium text-muted uppercase tracking-wide">{label}</label>
      <select
        id={id}
        value={value ?? ''}
        disabled={disabled || !brandId}
        aria-describedby={`${id}-help`}
        className="w-full px-3 py-2.5 rounded-lg text-sm bg-bg3 text-ink border border-border outline-none focus:border-accent disabled:opacity-50"
        onChange={(event) => onChange(event.target.value || null)}
      >
        <option value="">{noneLabel}</option>
        {stale && (
          <option value={value ?? ''} disabled>
            {isLoading ? 'Loading saved signature…' : 'Saved signature unavailable'}
          </option>
        )}
        {signatures.map((signature) => (
          <option key={signature.id} value={signature.id}>{signature.name}</option>
        ))}
      </select>
      <p id={`${id}-help`} className="text-xs text-muted">
        {!brandId
          ? 'Select a brand to choose its signature.'
          : isLoading
            ? 'Loading signatures…'
            : stale && !error
              ? 'The saved signature is inactive or unavailable. It is kept until you choose another option.'
              : !signatures.length
                ? 'This brand has no active signatures yet.'
                : help ?? ''}
      </p>
      {error && (
        <p role="alert" className="text-xs text-danger">
          Could not load signatures.{' '}
          <button type="button" className="underline" onClick={() => void mutate()}>Retry</button>
        </p>
      )}
    </div>
  )
}
