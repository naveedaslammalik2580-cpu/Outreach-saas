'use client'

import { useState } from 'react'
import { usePathname } from 'next/navigation'
import { useBrands } from '@/lib/context/brand-context'
import { Spinner } from '@/components/ui/Spinner'
import { Sidebar } from './Sidebar'
import { TopBar } from './TopBar'

/** "/sender-accounts/abc" → "Sender Accounts". Only a placeholder until the page mounts. */
function titleFor(pathname: string): string {
  if (pathname === '/dashboard') return 'Today'
  if (pathname.startsWith('/dashboard/')) return pathname.endsWith('/tasks') ? 'Tasks' : 'Reports'
  if (pathname === '/resources') return 'Email tools'
  const segment = pathname.split('/').filter(Boolean)[0] ?? 'dashboard'
  return segment.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')
}

/**
 * The signed-in application frame, shown while the user's brands load.
 *
 * Every dashboard page fetches brand-scoped data from the top of its own
 * component, so the page itself cannot mount until a brand is selected — a
 * request made before then would carry no brand and be thrown away. What *can*
 * render immediately is everything around it: the real sidebar, with working
 * navigation and sign-out, and the top bar. The page body appears in place of
 * the spinner as soon as brands arrive.
 */
export function PendingDashboardShell() {
  const pathname = usePathname()
  const { error, refresh } = useBrands()
  const [sidebarOpen, setSidebarOpen] = useState(false)

  return (
    <div className="workspace-shell min-h-screen bg-bg text-ink">
      <Sidebar isOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} />
      <div className="md:ml-[220px] flex flex-col min-h-screen">
        <TopBar title={titleFor(pathname)} menuOpen={sidebarOpen} onMenuClick={() => setSidebarOpen(true)} />
        <main className="mx-auto w-full max-w-[1460px] min-w-0 flex-1 px-4 py-5 lg:px-8 lg:py-7">
          <div role={error ? 'alert' : 'status'} aria-live="polite" className="flex items-center gap-3 text-sm text-muted">
            {error ? (
              <>
                <span className="text-danger">{error}</span>
                <button type="button" className="underline hover:text-ink" onClick={() => void refresh()}>Retry</button>
              </>
            ) : (
              <>
                <Spinner size="sm" className="text-accent" />
                Loading brands…
              </>
            )}
          </div>
        </main>
      </div>
    </div>
  )
}
