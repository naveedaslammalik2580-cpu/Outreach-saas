'use client'

import { useMemo } from 'react'
import { DashboardLayout } from '@/components/layout/DashboardLayout'
import { PageHeader } from '@/components/ui/PageHeader'
import { TabLayout, type TabDefinition } from '@/components/ui/TabLayout'
import { BatchesPanel } from '@/components/batches/BatchesPanel'
import { CampaignsPanel } from '@/components/campaigns/CampaignsPanel'
import { FollowUpsPanel } from '@/components/followups/FollowUpsPanel'
import { EmailHistoryPanel } from '@/components/emails/EmailHistoryPanel'
import { useAuth } from '@/lib/context/auth-context'

/**
 * Batches, campaigns, follow-ups and (for admins) email history, one tab each.
 *
 * These were four pages; the old URLs redirect here with `?tab=` set (see
 * next.config.js). Detail pages — /batches/[id], /campaigns/[id] — are unchanged.
 */
export default function OutreachPage() {
  const { isAdmin } = useAuth()

  const tabs = useMemo<TabDefinition[]>(() => [
    { id: 'batches', label: 'Batches', render: () => <BatchesPanel /> },
    { id: 'campaigns', label: 'Campaigns', render: () => <CampaignsPanel /> },
    { id: 'follow-ups', label: 'Follow-ups', render: () => <FollowUpsPanel /> },
    // Admin-only. Left out for a member, so `?tab=email-history` falls back to the first tab.
    ...(isAdmin ? [{ id: 'email-history', label: 'Email History', render: () => <EmailHistoryPanel /> }] : []),
  ], [isAdmin])

  return (
    <DashboardLayout title="Outreach">
      <PageHeader title="Outreach" subtitle="Batches, campaigns and follow-ups in one place" />
      <TabLayout tabs={tabs} ariaLabel="Outreach sections" storageKey="tabs:outreach" />
    </DashboardLayout>
  )
}
