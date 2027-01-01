'use client'

import { useState, useEffect, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { useAuth } from '@/lib/context/auth-context'
import { Sidebar } from './Sidebar'
import { TopBar } from './TopBar'
import { PageHeaderSlotContext, type PageHeaderContent } from './page-header-context'
import { Spinner } from '@/components/ui/Spinner'

interface DashboardLayoutProps {
  title: string
  children: React.ReactNode
}

export function DashboardLayout({ title, children }: DashboardLayoutProps) {
  const { user, loading, error, retry } = useAuth()
  const router = useRouter()
  const [sidebarOpen, setSidebarOpen] = useState(false)
  // The page's PageHeader registers its title here so the top bar
  // row carries them and content starts right under the bar.
  const [pageHeader, setPageHeader] = useState<PageHeaderContent | null>(null)
  const registerPageHeader = useCallback((header: PageHeaderContent | null) => {
    setPageHeader(header)
  }, [])

  useEffect(() => {
    // Only a definitive "signed out" redirects; an unanswered identity
    // check (error) shows a retry instead, and `?session=expired` stops
    // the edge bouncing /login back here on a signature-valid cookie
    // whose session is already dead. See app/dashboard/layout.tsx.
    if (!loading && !user && !error) {
      router.replace('/login?session=expired')
    }
  }, [user, loading, error, router])

  if (loading) {
    return (
      <div className="min-h-screen bg-bg flex items-center justify-center">
        <Spinner size="lg" className="text-accent" />
      </div>
    )
  }

  if (!user && error) {
    return (
      <div className="min-h-screen bg-bg flex items-center justify-center px-4">
        <div role="alert" className="flex items-center gap-3 text-sm text-muted">
          <span className="text-danger">{error}</span>
          <button type="button" className="underline hover:text-ink" onClick={retry}>Retry</button>
        </div>
      </div>
    )
  }

  if (!user) return null

  return (
    <div className="workspace-shell min-h-screen bg-bg text-ink">
      <Sidebar isOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} />
      <div className="md:ml-[220px] flex flex-col min-h-screen">
        <TopBar title={title} pageHeader={pageHeader} menuOpen={sidebarOpen} onMenuClick={() => setSidebarOpen(true)} />
        <main className="mx-auto w-full max-w-[1460px] min-w-0 flex-1 px-4 py-5 lg:px-8 lg:py-7">
          <PageHeaderSlotContext.Provider value={registerPageHeader}>
            {children}
          </PageHeaderSlotContext.Provider>
        </main>
      </div>
    </div>
  )
}
