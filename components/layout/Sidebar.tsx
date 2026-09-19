'use client'

import { useEffect } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useAuth } from '@/lib/context/auth-context'
import { useBrands } from '@/lib/context/brand-context'
import { ReplyCountBadge } from './ReplyCountBadge'
import type { Route } from 'next'

const NAV_ITEMS = [
  { href: '/dashboard', label: 'Dashboard', icon: '⊞' },
  { href: '/leads', label: 'Leads', icon: '👤' },
  { href: '/replies', label: 'Replies', icon: '💬' },
  { href: '/batches', label: 'Batches', icon: '🗂' },
  { href: '/campaigns', label: 'Campaigns', icon: '📨' },
  { href: '/followups', label: 'Follow-ups', icon: '🔔' },
  { href: '/templates', label: 'Templates', icon: '📝' },
  { href: '/signatures', label: 'Email Signatures', icon: '✍' },
  { href: '/sender-accounts', label: 'Sender Accounts', icon: '📧' },
  { href: '/activity', label: 'Activity', icon: '📋' },
  { href: '/notifications', label: 'Notifications', icon: '🔔' },
]

const ADMIN_ITEMS = [
  { href: '/brands', label: 'Brands', icon: 'B' },
  { href: '/team-performance', label: 'Team Performance', icon: '📊' },
  { href: '/emails', label: 'Email Logs', icon: '📬' },
]

/** Pinned to the bottom of the sidebar, outside the scrolling list. Admin-only, like the page. */
const SETTINGS_ITEM = { href: '/settings', label: 'Settings', icon: '⚙' }

interface SidebarProps {
  isOpen: boolean
  onClose: () => void
}

export function Sidebar({ isOpen, onClose }: SidebarProps) {
  const pathname = usePathname()
  const { isAdmin } = useAuth()
  // The reply badge polls a brand-scoped count, so it waits for a brand.
  const { ready: brandsReady } = useBrands()

  const renderItem = (item: { href: string; label: string; icon: string }) => {
    const active =
      pathname === item.href ||
      (item.href !== '/dashboard' && pathname.startsWith(item.href))
    return (
      <Link
        key={item.href}
        aria-current={active ? 'page' : undefined}
        href={item.href as Route}
        onClick={onClose}
        // Active: white on solid violet (≈5.7:1). It was gold text on a faint gold
        // tint over the dark sidebar, which was hard to read.
        className={`
          flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-sm font-medium
          min-h-[44px] transition-all duration-150
          ${active
            ? 'bg-[rgb(124,58,237)] text-white font-semibold shadow-sm shadow-black/20'
            : 'text-muted hover:bg-bg3 hover:text-ink'
          }
        `}
      >
        <span className="text-base leading-none" aria-hidden="true">{item.icon}</span>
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
          fixed inset-0 z-40 bg-black/60 backdrop-blur-sm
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
          md:translate-x-0
          ${isOpen ? 'translate-x-0' : '-translate-x-full'}
        `}
        aria-label="Sidebar"
      >
        <div className="shrink-0 px-6 py-5 border-b border-border">
          {/* The product wordmark — the application's name, not the tenant's;
              the workspace and brand are shown by the brand selector in the top
              bar. The most prominent element in the sidebar. */}
          <Link
            href="/"
            onClick={onClose}
            className="block text-2xl font-bold leading-none tracking-tight text-ink hover:opacity-80 transition-opacity focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent rounded"
            aria-label="Outreach home page"
            title="Go to the home page"
          >
            out<span className="text-accent">reach</span>
          </Link>
          <p className="mt-1.5 text-xs text-muted">Email Outreach Platform</p>
        </div>

        <nav
          className="flex-1 min-h-0 overflow-y-auto py-5 px-3 flex flex-col gap-1"
          aria-label="Main navigation"
        >
          {NAV_ITEMS.map(renderItem)}

          {isAdmin && (
            <>
              <p
                id="sidebar-admin-heading"
                className="mt-4 mb-1 px-3 text-xs font-medium uppercase tracking-wide text-muted"
              >
                Admin
              </p>
              <div role="group" aria-labelledby="sidebar-admin-heading" className="flex flex-col gap-1">
                {ADMIN_ITEMS.map(renderItem)}
              </div>
            </>
          )}
        </nav>

        {/* Settings, pinned. The sidebar is a full-height flex column and only
            the list above scrolls, so this footer stays on screen at any scroll
            position or zoom level; `sticky bottom-0` and a solid background are
            belt and braces in case the column ever becomes the scroller. The
            account name, email and sign-out live in the avatar menu. */}
        {isAdmin && (
          <div className="sticky bottom-0 shrink-0 border-t border-border bg-bg2 px-3 py-3" role="group" aria-label="Settings">
            {renderItem(SETTINGS_ITEM)}
          </div>
        )}
      </aside>
    </>
  )
}
