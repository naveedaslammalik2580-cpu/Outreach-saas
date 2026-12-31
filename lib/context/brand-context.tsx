'use client'

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import { SWRConfig } from 'swr'
import { useAuth } from './auth-context'
import { apiRequest } from '@/lib/client/api'
import { setRequestBrand, type BrandSummary } from '@/lib/client/brands'
import { isPublicPath } from '@/lib/auth/publicPaths'

type BrandContextValue = {
  brands: BrandSummary[]
  selectedId: string
  activeBrand: BrandSummary | null
  select: (id: string) => void
  refresh: () => Promise<void>
  /**
   * True once the signed-in user's brands have loaded and a brand is selected.
   *
   * Brand-scoped requests carry the selected brand, so anything that fetches
   * brand-scoped data must wait for this. It used to be enforced by replacing
   * the entire application — every route, including the public landing page —
   * with a bare "Loading brands…" line until `/api/brands` answered. Public
   * pages now render at once, and dashboard routes show the real navigation
   * while only the page body waits.
   */
  ready: boolean
  /** Why brands could not be loaded, when they could not. */
  error: string | null
}
const Context = createContext<BrandContextValue | null>(null)

export function BrandProvider({ children, pendingShell = null }: {
  children: React.ReactNode
  /** Drawn in place of a dashboard page while its brands load. */
  pendingShell?: React.ReactNode
}) {
  const pathname = usePathname()
  const generation = useRef(0)
  // Brands fetch started before the session resolves (see effect below).
  const earlyBrands = useRef<Promise<{ data: BrandSummary[] | null; error: string | null }> | null>(null)
  const { user, isAdmin, loading: authLoading } = useAuth()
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
    // The summary view: exactly what the selector and brand pickers need, in one
    // query, without the per-brand record counts the full view computes.
    // The early fetch is consumed exactly once. Reusing it on every refresh
    // meant a saved brand edit never appeared: refresh() kept resolving the
    // first-paint list, so the selector and Brands tab showed the old name
    // until a full page reload.
    const early = earlyBrands.current
    earlyBrands.current = null
    const result = await (early ?? apiRequest<BrandSummary[]>('GET', '/api/brands?view=summary'))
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
  // Start the brands request at first paint on dashboard routes, in parallel
  // with `/api/auth/me`, instead of waiting for the session to resolve first.
  // The request is cookie-authenticated server-side, so it does not need the
  // user object; `refresh` still applies selection/remembered-brand logic
  // once the user is known. This removes one sequential round-trip stage
  // (auth -> brands -> page data becomes auth+brands -> page data).
  useEffect(() => {
    if (!isPublicPath(pathname) && !earlyBrands.current) {
      earlyBrands.current = apiRequest<BrandSummary[]>('GET', '/api/brands?view=summary')
    }
  }, [pathname])

  // Discard the old workspace before rendering children for a new identity.
  const [previousKey, setPreviousKey] = useState(key)
  if (key !== previousKey) {
    setPreviousKey(key)
    setLoadedFor(null)
    setError(null)
    setBrands([])
    setSelectedId('__none__')
  }
  useEffect(() => {
    setRequestBrand('__none__')
    if (user) void refresh()
    return () => { generation.current += 1 }
  }, [user, refresh])
  const select = (id: string) => {
    if ((isAdmin && id === 'all') || brands.some(b => b.id === id)) choose(id)
  }
  const ready = Boolean(user && loadedFor === user.id)
  // Public pages never read brands, so they render at once for everyone. A
  // dashboard page waits — its data requests need the selected brand — but only
  // its body: `pendingShell` draws the real navigation around it meanwhile.
  //
  // That includes the moment before the session is known. With no user yet, a
  // dashboard page used to mount and fire its first request unscoped, before
  // `/api/auth/me` had even answered — a wasted round trip on every refresh.
  const waiting = !isPublicPath(pathname) && (authLoading || (Boolean(user) && !ready))
  return <Context.Provider value={{ brands, selectedId, activeBrand: brands.find(b => b.id === selectedId && b.status === 'ACTIVE') ?? null, select, refresh, ready, error }}>
    {waiting
      ? pendingShell
      : <SWRConfig key={`${user?.id ?? 'signed-out'}:${selectedId}`} value={{ provider: () => new Map() }}>{children}</SWRConfig>}
  </Context.Provider>
}

export function useBrands() {
  const context = useContext(Context)
  if (!context) throw new Error('BrandProvider is required')
  return context
}
