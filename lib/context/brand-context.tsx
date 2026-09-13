'use client'

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { SWRConfig } from 'swr'
import { useAuth } from './auth-context'
import { apiRequest } from '@/lib/client/api'
import { setRequestBrand, type BrandSummary } from '@/lib/client/brands'

type BrandContextValue = {
  brands: BrandSummary[]
  selectedId: string
  activeBrand: BrandSummary | null
  select: (id: string) => void
  refresh: () => Promise<void>
}
const Context = createContext<BrandContextValue | null>(null)

export function BrandProvider({ children }: { children: React.ReactNode }) {
  const generation = useRef(0)
  const { user, isAdmin } = useAuth()
  const [brands, setBrands] = useState<BrandSummary[]>([])
  const [selectedId, setSelectedId] = useState('__none__')
  const [loadedFor, setLoadedFor] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const key = user ? `outreach-brand:${user.workspaceId}:${user.id}` : null
  const choose = useCallback((id: string) => {
    setRequestBrand(id)
    setSelectedId(id)
    if (key) {
      try { localStorage.setItem(key, id) } catch { /* Storage is optional. */ }
    }
  }, [key])
  const refresh = useCallback(async () => {
    if (!user) return
    const version = ++generation.current
    const result = await apiRequest<BrandSummary[]>('GET', '/api/brands')
    if (version !== generation.current) return
    if (result.error || !result.data) { setError(result.error ?? 'Could not load brands'); return }
    const available = result.data
    setBrands(available)
    let remembered: string | null = null
    try { remembered = key ? localStorage.getItem(key) : null } catch { /* Storage is optional. */ }
    const valid = remembered && (available.some(b => b.id === remembered) || (isAdmin && remembered === 'all'))
    if (!valid && key) { try { localStorage.removeItem(key) } catch { /* Storage is optional. */ } }
    choose(valid && remembered ? remembered : isAdmin ? 'all' : available[0]?.id ?? '__none__')
    setError(null)
    setLoadedFor(user.id)
  }, [user, key, isAdmin, choose])
  useEffect(() => {
    setRequestBrand('__none__')
    setLoadedFor(null)
    if (user) void refresh()
    else { setBrands([]); setSelectedId('__none__') }
    return () => { generation.current += 1 }
  }, [user, refresh])
  const select = (id: string) => {
    if ((isAdmin && id === 'all') || brands.some(b => b.id === id)) choose(id)
  }
  if (user && loadedFor !== user.id) return <main className="p-8 text-ink" aria-live="polite">
    {error ?? 'Loading brands…'}{error && <button className="ml-4 underline" onClick={() => void refresh()}>Retry</button>}
  </main>
  return <Context.Provider value={{ brands, selectedId, activeBrand: brands.find(b => b.id === selectedId && b.status === 'ACTIVE') ?? null, select, refresh }}>
    <SWRConfig key={`${user?.id ?? 'signed-out'}:${selectedId}`} value={{ provider: () => new Map() }}>{children}</SWRConfig>
  </Context.Provider>
}

export function useBrands() {
  const context = useContext(Context)
  if (!context) throw new Error('BrandProvider is required')
  return context
}
