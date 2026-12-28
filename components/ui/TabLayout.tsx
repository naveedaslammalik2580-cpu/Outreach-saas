'use client'

import { Suspense, createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import type { Route } from 'next'

export interface TabDefinition {
  /** The `?tab=` value. Kebab-case, stable: old redirects and bookmarks point at it. */
  id: string
  label: string
  /** Called only while the tab is active, so an inactive tab fetches nothing. */
  render: () => React.ReactNode
}

interface TabLayoutProps {
  tabs: TabDefinition[]
  /** Accessible name for the tab list. */
  ariaLabel: string
  /** localStorage key for the last tab chosen on this page. */
  storageKey: string
  /** Shown when the URL names no tab (or one this viewer cannot see) and none is remembered. Defaults to the first tab. */
  defaultTab?: string
}

/** Slot for the active tab's primary action, rendered at the right end of
 *  the tabs row so it needs no row of its own below the tabs. */
const TabActionsSlotContext = createContext<((actions: React.ReactNode) => void) | null>(null)

/** Register this tab's primary action button into the tabs row (top-right). */
export function useTabActions(actions: React.ReactNode) {
  const register = useContext(TabActionsSlotContext)
  useEffect(() => {
    if (!register) return
    register(actions)
    return () => register(null)
  }, [register, actions])
}

function readStoredTab(key: string): string | null {
  try { return window.localStorage.getItem(key) } catch { return null }
}

function storeTab(key: string, id: string) {
  try { window.localStorage.setItem(key, id) } catch { /* private mode or blocked storage */ }
}

/**
 * A page split into tabs, with the active tab in the URL (`?tab=`).
 *
 * The URL is the source of truth, so a link, a bookmark and the browser's
 * back/forward buttons all land on the right tab. Changing tab pushes a history
 * entry without a full reload. Only the active tab's content is rendered, so
 * each tab fetches its own data when it is first opened and never before.
 *
 * With no `?tab=` in the URL the last tab chosen on this page is restored from
 * localStorage. A tab the viewer cannot see — the caller leaves it out of
 * `tabs` — falls back to the default, whatever the URL says.
 */
export function TabLayout(props: TabLayoutProps) {
  // useSearchParams needs a Suspense boundary, or the whole page bails out of
  // static rendering at build time.
  return (
    <Suspense fallback={null}>
      <TabLayoutInner {...props} />
    </Suspense>
  )
}

function TabLayoutInner({ tabs, ariaLabel, storageKey, defaultTab }: TabLayoutProps) {
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const requested = searchParams.get('tab')

  const ids = useMemo(() => tabs.map((t) => t.id), [tabs])
  const fallback = defaultTab && ids.includes(defaultTab) ? defaultTab : ids[0]

  // Read during render only when the URL is silent; storage is per viewer and
  // may be unavailable, in which case the default applies.
  const stored = requested === null && typeof window !== 'undefined' ? readStoredTab(storageKey) : null
  const activeId =
    requested !== null && ids.includes(requested) ? requested
      : stored !== null && ids.includes(stored) ? stored
        : fallback

  useEffect(() => {
    if (activeId) storeTab(storageKey, activeId)
  }, [activeId, storageKey])

  const select = useCallback((id: string) => {
    if (id === activeId) return
    const params = new URLSearchParams(searchParams.toString())
    params.set('tab', id)
    // Tab-specific query values (a page number, a highlight) belong to the tab
    // being left, so only `tab` is carried over.
    for (const key of Array.from(params.keys())) if (key !== 'tab') params.delete(key)
    router.push(`${pathname}?${params.toString()}` as Route, { scroll: false })
  }, [activeId, pathname, router, searchParams])

  const [tabActions, setTabActions] = useState<React.ReactNode>(null)
  const registerTabActions = useCallback((actions: React.ReactNode) => {
    setTabActions(actions)
  }, [])

  const active = tabs.find((t) => t.id === activeId)

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4 border-b border-border">
      <div role="tablist" aria-label={ariaLabel} className="flex max-w-full gap-1 overflow-x-auto overflow-y-hidden">
        {tabs.map((tab) => {
          const selected = tab.id === activeId
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`tab-${tab.id}`}
              aria-selected={selected}
              aria-controls={`tabpanel-${tab.id}`}
              onClick={() => select(tab.id)}
              className={`px-4 py-2 text-sm font-medium whitespace-nowrap transition-colors border-b-2 -mb-px ${
                selected ? 'border-accent text-accent' : 'border-transparent text-muted hover:text-ink'
              }`}
            >
              {tab.label}
            </button>
          )
        })}
      </div>
      {tabActions && <div className="flex max-w-full flex-wrap items-center gap-2 pb-1.5">{tabActions}</div>}
      </div>

      {active && (
        <div role="tabpanel" id={`tabpanel-${active.id}`} aria-labelledby={`tab-${active.id}`}>
          <TabActionsSlotContext.Provider value={registerTabActions}>
            {active.render()}
          </TabActionsSlotContext.Provider>
        </div>
      )}
    </>
  )
}

/** The subtitle and action buttons at the top of a tab. The page's PageHeader owns the only <h1>. */
export function TabPanelHeader({ subtitle, actions }: { subtitle?: React.ReactNode; actions?: React.ReactNode }) {
  if (!subtitle && !actions) return null
  return (
    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-4">
      {subtitle ? <p className="text-sm text-muted">{subtitle}</p> : <span />}
      {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
    </div>
  )
}
