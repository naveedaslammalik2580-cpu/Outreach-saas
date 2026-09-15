'use client'

import { BrandSelector } from '@/components/brands/BrandSelector'
import { useAuth } from '@/lib/context/auth-context'
import { useBrands } from '@/lib/context/brand-context'
import { NotificationBell } from '@/components/notifications/NotificationBell'

interface TopBarProps {
  title: string
  onMenuClick: () => void
  menuOpen?: boolean
}

export function TopBar({ title, onMenuClick, menuOpen = false }: TopBarProps) {
  const { user } = useAuth()
  const { ready: brandsReady } = useBrands()

  const initials = user
    ? user.name
        .split(' ')
        .map((n) => n[0])
        .join('')
        .toUpperCase()
        .slice(0, 2)
    : '?'

  return (
    <header className="flex items-center justify-between px-4 md:px-8 py-4 border-b border-border bg-bg/90 backdrop-blur-sm">
      <div className="flex items-center gap-3">
        {/* Hamburger — visible only below md */}
        <button
          onClick={onMenuClick}
          className="md:hidden flex items-center justify-center w-[44px] h-[44px] rounded-lg text-muted hover:text-ink hover:bg-bg3 transition-colors duration-150"
          aria-label="Open navigation menu"
          aria-expanded={menuOpen}
          aria-controls="dashboard-sidebar"
        >
          <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
            <path
              d="M2 4h14M2 9h14M2 14h14"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </button>
        {/* The section label, not the page heading. Each page renders its own
            single <h1> through PageHeader, so this must not be a heading too. */}
        <p className="text-2xl font-extrabold tracking-tight text-ink">{title}</p>
      </div>

      <div className="flex items-center gap-3 md:gap-4">
        <span className="hidden sm:flex items-center gap-2 text-muted text-sm">
          <span className="w-2 h-2 rounded-full bg-success" aria-hidden="true" />
          Live
        </span>
        <BrandSelector />
        {/* The bell polls brand-scoped counts, so it waits for a brand. */}
        {brandsReady && <NotificationBell />}
        <div
          className="w-9 h-9 rounded-full bg-accent/20 border border-accent/40 flex items-center justify-center text-accent text-[11px] font-bold shrink-0"
          title={user?.name ?? ''}
          aria-label={user?.name ?? 'User avatar'}
        >
          {initials}
        </div>
      </div>
    </header>
  )
}
