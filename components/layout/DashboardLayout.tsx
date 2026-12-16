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
  const { user, loading } = useAuth()
  const router = useRouter()
  const [sidebarOpen, setSidebarOpen] = useState(false)
  // The page's PageHeader registers its title/subtitle here so the top bar
  // row carries them and content starts right under the bar.
  const [pageHeader, setPageHeader] = useState<PageHeaderContent | null>(null)
  const registerPageHeader = useCallback((header: PageHeaderContent | null) => {
    setPageHeader(header)
  }, [])

  useEffect(() => {
    if (!loading && !user) {
      router.replace('/login')
    }
  }, [user, loading, router])

  if (loading) {
    return (
      <div className="min-h-screen bg-bg flex items-center justify-center">
        <Spinner size="lg" className="text-accent" />
      </div>
    )
  }

  if (!user) return null

  return (
    <div className="min-h-screen bg-bg text-ink">
      <Sidebar isOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} />
      <div className="md:ml-[220px] flex flex-col min-h-screen">
        <TopBar title={title} pageHeader={pageHeader} menuOpen={sidebarOpen} onMenuClick={() => setSidebarOpen(true)} />
        <main className="flex-1 px-4 py-4 md:px-8 md:py-5">
          <PageHeaderSlotContext.Provider value={registerPageHeader}>
            {children}
          </PageHeaderSlotContext.Provider>
        </main>
      </div>
    </div>
  )
}
