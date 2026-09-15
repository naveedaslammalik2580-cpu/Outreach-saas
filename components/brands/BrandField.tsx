'use client'

import { useId } from 'react'
import { useBrands } from '@/lib/context/brand-context'

interface BrandFieldProps {
  value: string
  onChange: (brandId: string) => void
  error?: string
  /** Brand is fixed once a record exists: moving one between brands is not an edit. */
  disabled?: boolean
  /** Name of the thing being created, for the "no brands" message. */
  noun: string
}

/**
 * Picks the brand a new template or sender account belongs to.
 *
 * Why this is an explicit field rather than the brand selector in the top bar:
 * that selector is a *filter* and is allowed to sit on "All Brands". When it
 * did, the client sent no `brandId` at all and the API answered "Select a
 * brand." — correctly, but with nothing in the UI the person could use to
 * select one. Creation was simply impossible from the default view.
 *
 * Only ACTIVE brands are offered. An archived brand keeps its history but
 * cannot take new work, and the server enforces that independently; offering
 * one here would only produce a refusal the person could not have predicted.
 * The listed brands come from `/api/brands`, which already returns just the
 * brands the signed-in actor may work in — so a member sees their assignments
 * and nothing else. That is a convenience, not the boundary: the boundary is
 * re-derived server-side on every write.
 */
export function BrandField({ value, onChange, error, disabled = false, noun }: BrandFieldProps) {
  const { brands } = useBrands()
  const id = useId()
  const errorId = error ? `${id}-error` : undefined

  const selectable = brands.filter((brand) => brand.status === 'ACTIVE')
  // A record can legitimately sit in a brand that has since been archived. Keep
  // showing it while editing rather than silently blanking the field.
  const current = brands.find((brand) => brand.id === value)
  const options = current && !selectable.some((b) => b.id === current.id) ? [...selectable, current] : selectable

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-xs font-medium text-muted uppercase tracking-wide">
        Brand <span className="text-danger ml-1">*</span>
      </label>
      <select
        id={id}
        value={value}
        disabled={disabled || options.length === 0}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={Boolean(error)}
        aria-describedby={errorId}
        className={`w-full px-3 py-2.5 rounded-lg text-sm bg-bg3 text-ink border outline-none transition-colors duration-150 disabled:opacity-50 disabled:cursor-not-allowed ${
          error ? 'border-danger focus:border-danger' : 'border-border focus:border-accent'
        }`}
      >
        <option value="">Select a brand…</option>
        {options.map((brand) => (
          <option key={brand.id} value={brand.id}>
            {brand.name}
            {brand.status === 'ARCHIVED' ? ' (archived)' : ''}
          </option>
        ))}
      </select>
      {error && (
        <p id={errorId} role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
      {!disabled && selectable.length === 0 && (
        <p className="text-xs text-muted">
          You have no active brands assigned, so you cannot create a {noun} yet. Ask a workspace
          admin to assign you to a brand.
        </p>
      )}
    </div>
  )
}
