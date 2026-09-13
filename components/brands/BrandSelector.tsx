'use client'
import { useBrands } from '@/lib/context/brand-context'
import { useAuth } from '@/lib/context/auth-context'

export function BrandSelector() {
  const { brands, selectedId, select } = useBrands()
  const { isAdmin } = useAuth()
  return <label className="flex flex-col text-xs text-muted gap-1 min-w-0">
    Brand
    <select aria-label="Brand" className="max-w-[190px] rounded-lg border border-border bg-bg2 text-ink p-2" value={selectedId} onChange={e => select(e.target.value)} disabled={!brands.length && !isAdmin}>
      {isAdmin && <option value="all">All Brands</option>}
      {!isAdmin && !brands.length && <option value="__none__">No brand access assigned</option>}
      {brands.map(b => <option key={b.id} value={b.id}>{b.name}{b.status === 'ARCHIVED' ? ' (archived)' : ''}</option>)}
    </select>
  </label>
}
