'use client'

import { useEffect } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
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
  { href: '/sender-accounts', label: 'Sender Accounts', icon: '📧' },
  { href: '/activity', label: 'Activity', icon: '📋' },
  { href: '/notifications', label: 'Notifications', icon: '🔔' },
]

const ADMIN_ITEMS = [
  { href: '/brands', label: 'Brands', icon: 'B' },
  { href: '/admin/unmatched-replies', label: 'Unmatched Replies', icon: '📭' },
  { href: '/team-performance', label: 'Team Performance', icon: '📊' },
  { href: '/emails', label: 'Email Logs', icon: '📬' },
  { href: '/settings', label: 'Settings', icon: '⚙' },
]

interface SidebarProps {
  isOpen: boolean
  onClose: () => void
}

export function Sidebar({ isOpen, onClose }: SidebarProps) {
  const pathname = usePathname()
  const router = useRouter()
  const { user, logout, isAdmin } = useAuth()
  // The reply badge polls a brand-scoped count, so it waits for a brand.
  const { ready: brandsReady } = useBrands()

  const handleSignOut = async () => {
    await logout()
    router.replace('/login')
  }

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
        className={`
          flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-[13px] font-medium
          min-h-[44px] transition-all duration-150
          ${active
            ? 'bg-accent/10 text-accent font-bold ring-1 ring-accent/40'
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
          fixed top-0 left-0 h-full w-[220px] z-50
          brand-sidebar bg-bg2 border-r border-border
          flex flex-col
          transition-transform duration-200 ease-in-out
          md:translate-x-0
          ${isOpen ? 'translate-x-0' : '-translate-x-full'}
        `}
        aria-label="Sidebar"
      >
        <div className="px-6 py-7 border-b border-border">
          {/* The product wordmark, identical to the marketing header in
              `app/page.tsx`. It is the application's name, not the tenant's —
              the workspace and brand are shown by the brand selector in the top
              bar. */}
          <Link
            href="/"
            onClick={onClose}
            className="text-lg font-extrabold tracking-tight text-ink hover:opacity-80 transition-opacity"
            aria-label="Outreach home page"
          >
            out<span className="text-accent">reach</span>
          </Link>
        </div>

        <nav
          className="flex-1 overflow-y-auto py-5 px-3 flex flex-col gap-1"
          aria-label="Main navigation"
        >
          {NAV_ITEMS.map(renderItem)}

          {isAdmin && (
            <>
              <p
                id="sidebar-admin-heading"
                className="mt-4 mb-1 px-3 text-[10px] font-bold uppercase tracking-wider text-muted"
              >
                Admin
              </p>
              <div role="group" aria-labelledby="sidebar-admin-heading" className="flex flex-col gap-1">
                {ADMIN_ITEMS.map(renderItem)}
              </div>
            </>
          )}
        </nav>

        <div className="px-5 py-4 border-t border-border">
          {user && (
            <div className="mb-3">
              <p className="text-[12px] font-semibold text-ink truncate">{user.name}</p>
              <p className="text-[11px] text-muted font-mono truncate">{user.email}</p>
            </div>
          )}
          <Link
            href="/"
            onClick={onClose}
            className="w-full text-left text-[11px] text-muted hover:text-ink transition-colors min-h-[44px] flex items-center gap-2"
          >
            <span aria-hidden="true">⌂</span>
            Home page
          </Link>
          <button
            type="button"
            onClick={() => void handleSignOut()}
            className="w-full text-left text-[11px] text-muted hover:text-danger transition-colors min-h-[44px] flex items-center"
          >
            Sign out
          </button>
        </div>
      </aside>
    </>
  )
}
