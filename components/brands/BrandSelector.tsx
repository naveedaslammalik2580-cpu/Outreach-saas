'use client'
import { useBrands } from '@/lib/context/brand-context'
import { useAuth } from '@/lib/context/auth-context'

/**
 * The brand filter in the top bar: a single compact dropdown.
 *
 * No visible "Brand" label — the options (brand names, "All Brands") explain
 * themselves — but it keeps an accessible name for screen readers.
 */
export function BrandSelector() {
  const { brands, selectedId, select } = useBrands()
  const { isAdmin } = useAuth()
  return (
    <select
      aria-label="Brand"
      title="Brand"
      className="h-9 max-w-[26vw] sm:max-w-[180px] truncate rounded-lg border border-border bg-bg2 px-2.5 text-sm text-ink outline-none focus:border-accent disabled:opacity-60"
      value={selectedId}
      onChange={(e) => select(e.target.value)}
      disabled={!brands.length && !isAdmin}
    >
      {isAdmin && <option value="all">All Brands</option>}
      {!isAdmin && !brands.length && <option value="__none__">No brand access assigned</option>}
      {brands.map((b) => (
        <option key={b.id} value={b.id}>{b.name}{b.status === 'ARCHIVED' ? ' (archived)' : ''}</option>
      ))}
    </select>
  )
}
