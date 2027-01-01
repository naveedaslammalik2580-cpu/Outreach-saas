'use client'

import { useEffect } from 'react'
import Link from 'next/link'
import { BrandMark } from '@/components/ui/BrandMark'
import { usePathname } from 'next/navigation'
import { useAuth } from '@/lib/context/auth-context'
import { useBrands } from '@/lib/context/brand-context'
import { LineIcon, type IconName } from '@/components/ui/LineIcon'
import { ReplyCountBadge } from './ReplyCountBadge'
import type { Route } from 'next'

interface NavItem {
  href: string
  label: string
  icon: IconName
  /** Other paths that belong to this item, such as its detail pages. */
  also?: string[]
}

const NAV_ITEMS: NavItem[] = [
  { href: '/dashboard', label: 'Today', icon: 'today' },
  { href: '/leads', label: 'Leads', icon: 'leads' },
  { href: '/outreach', label: 'Outreach', icon: 'outreach', also: ['/batches'] },
  { href: '/replies', label: 'Replies', icon: 'replies' },
  { href: '/dashboard/tasks', label: 'Tasks', icon: 'tasks' },
]
const TOOL_ITEMS: NavItem[] = [
  { href: '/resources', label: 'Email tools', icon: 'tools' },
  { href: '/dashboard/reports', label: 'Reports', icon: 'reports' },
]
const SETTINGS_ITEM: NavItem = { href: '/settings', label: 'Settings', icon: 'settings' }

const within = (pathname: string, base: string) => pathname === base || pathname.startsWith(`${base}/`)

interface SidebarProps {
  isOpen: boolean
  onClose: () => void
}

export function Sidebar({ isOpen, onClose }: SidebarProps) {
  const pathname = usePathname()
  const { isAdmin } = useAuth()
  // The reply badge polls a brand-scoped count, so it waits for a brand.
  const { ready: brandsReady } = useBrands()

  const renderItem = (item: NavItem) => {
    const active = item.href === '/dashboard' ? pathname === item.href : [item.href, ...(item.also ?? [])].some((base) => within(pathname, base))
    return (
      <Link
        key={item.href}
        aria-current={active ? 'page' : undefined}
        href={item.href as Route}
        onClick={onClose}
        className={`
          flex items-center gap-3 px-3 py-2.5 rounded-[9px] text-sm font-medium
          min-h-[44px] transition-all duration-150
          ${active
            ? 'bg-[#efecff] text-accent font-semibold'
            : 'text-muted hover:bg-bg3 hover:text-ink'
          }
        `}
      >
        <LineIcon name={item.icon} />
        {item.label}
        {item.href === '/replies' && brandsReady && <ReplyCountBadge />}
      </Link>
    )
  }

  // Lock body scroll on mobile when drawer is open
  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = 'hidden'
    } else {
      document.body.style.overflow = ''
    }
    return () => { document.body.style.overflow = '' }
  }, [isOpen])

  useEffect(() => {
    if (!isOpen) return
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', closeOnEscape)
    return () => document.removeEventListener('keydown', closeOnEscape)
  }, [isOpen, onClose])

  return (
    <>
      {/* Backdrop — mobile only, fades in/out */}
      <div
        className={`
          fixed inset-0 z-40 bg-slate-950/30 backdrop-blur-sm
          transition-opacity duration-200
          md:hidden
          ${isOpen ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'}
        `}
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Sidebar panel */}
      <aside
        id="dashboard-sidebar"
        className={`
          fixed inset-y-0 left-0 h-[100dvh] w-[220px] z-50 overflow-hidden
          brand-sidebar bg-bg2 border-r border-border
          flex flex-col
          transition-transform duration-200 ease-in-out
          md:visible md:translate-x-0
          ${isOpen ? 'visible translate-x-0' : 'invisible -translate-x-full'}
        `}
        aria-label="Sidebar"
      >
        <div className="flex h-16 shrink-0 items-center justify-between px-5">
          <Link href="/" onClick={onClose} className="flex items-center gap-2 text-xl font-bold tracking-[-.04em] text-ink"
            aria-label="Tetramagnet home page" title="Go to the home page">
            <BrandMark size={31} />
            Tetramagnet
          </Link>
          <button type="button" aria-label="Close navigation" className="md:hidden p-2 -mr-3 text-muted" onClick={onClose}><LineIcon name="close" /></button>
        </div>

        <nav
          className="flex-1 min-h-0 overflow-y-auto py-5 px-3 flex flex-col gap-1"
          aria-label="Main navigation"
        >
          <p className="nav-label">Workspace</p>
          {NAV_ITEMS.map(renderItem)}
          <div className="my-3 mx-3 border-t border-border" />
          <p className="nav-label">Manage</p>
          {TOOL_ITEMS.map(renderItem)}
        </nav>

        {isAdmin && (
          <div className="sticky bottom-0 shrink-0 border-t border-border bg-bg2 px-3 py-3" role="group" aria-labelledby="sidebar-admin-heading">
            <p id="sidebar-admin-heading" className="mb-1 px-3 text-xs font-medium uppercase tracking-wide text-muted">
              Admin
            </p>
            {renderItem(SETTINGS_ITEM)}
          </div>
        )}
      </aside>
    </>
  )
}
