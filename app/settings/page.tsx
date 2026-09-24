'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { DashboardLayout } from '@/components/layout/DashboardLayout'
import { PageHeader } from '@/components/ui/PageHeader'
import { TabLayout, type TabDefinition } from '@/components/ui/TabLayout'
import { BrandsPanel } from '@/components/brands/BrandsPanel'
import { TeamPanel } from '@/components/settings/TeamPanel'
import { PerformancePanel } from '@/components/settings/PerformancePanel'
import { WorkspaceSettingsPanel } from '@/components/settings/WorkspaceSettingsPanel'
import { useAuth } from '@/lib/context/auth-context'

/**
 * Admin-only. Brands and Team Performance were their own pages; the old URLs
 * redirect here with `?tab=` set (see next.config.js).
 */
const TABS: TabDefinition[] = [
  { id: 'brands', label: 'Brands', render: () => <BrandsPanel /> },
  { id: 'team', label: 'Team', render: () => <TeamPanel /> },
  { id: 'performance', label: 'Performance', render: () => <PerformancePanel /> },
  { id: 'settings', label: 'Settings', render: () => <WorkspaceSettingsPanel /> },
]

export default function SettingsPage() {
  const router = useRouter()
  const { loading, isAdmin } = useAuth()

  useEffect(() => {
    if (!loading && !isAdmin) {
      router.replace('/dashboard')
    }
  }, [loading, isAdmin, router])

  // Nothing renders — and no tab fetches — for a member, who is being redirected.
  if (loading || !isAdmin) return null

  return (
    <DashboardLayout title="Settings">
      <PageHeader title="Settings" subtitle="Manage brands, your team and workspace settings" />
      <TabLayout tabs={TABS} ariaLabel="Settings sections" storageKey="tabs:settings" />
    </DashboardLayout>
  )
}
