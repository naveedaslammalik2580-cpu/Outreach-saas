'use client'

import { BrandSelector } from '@/components/brands/BrandSelector'
import { useBrands } from '@/lib/context/brand-context'
import { UserMenu } from './UserMenu'
import { NotificationBell } from '@/components/notifications/NotificationBell'
import type { PageHeaderContent } from './page-header-context'

interface TopBarProps {
  /** Fallback title until the page's PageHeader registers its own. */
  title?: string
  /** Title registered by the page's PageHeader, shown in this row. */
  pageHeader?: PageHeaderContent | null
  onMenuClick: () => void
  menuOpen?: boolean
}

export function TopBar({ title, pageHeader, onMenuClick, menuOpen = false }: TopBarProps) {
  const { ready: brandsReady } = useBrands()
  const heading = pageHeader?.title ?? title

  return (
    <header className="flex items-center justify-between gap-2 px-3 md:px-5 lg:px-8 h-16 border-b border-border bg-bg2">
      <div className="flex items-center gap-1 md:gap-3 min-w-0">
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
        {/* The page name lives in this top row, registered by the page's
            PageHeader, so content starts immediately under the bar. */}
        {heading && (
          <h1 className="text-lg md:text-xl font-semibold tracking-[-.035em] text-ink truncate">{heading}</h1>
        )}
      </div>

      <div className="flex items-center gap-1 sm:gap-3 shrink-0">
        <BrandSelector />
        {/* The bell polls brand-scoped counts, so it waits for a brand. */}
        {brandsReady && <NotificationBell />}
        <UserMenu />
      </div>
    </header>
  )
}
