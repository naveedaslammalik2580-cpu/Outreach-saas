'use client'

import './outreach.css'
import { useMemo } from 'react'
import { DashboardLayout } from '@/components/layout/DashboardLayout'
import { PageHeader } from '@/components/ui/PageHeader'
import { TabLayout, type TabDefinition } from '@/components/ui/TabLayout'
import { ScheduledPanel } from '@/components/emails/ScheduledPanel'
import { BatchesPanel } from '@/components/batches/BatchesPanel'
import { FollowUpsPanel } from '@/components/followups/FollowUpsPanel'
import { EmailHistoryPanel } from '@/components/emails/EmailHistoryPanel'
import { useAuth } from '@/lib/context/auth-context'

/**
 * Batches, follow-ups and (for admins) email history, one tab each.
 * Legacy Campaigns is retired (2026-12-20): no tab, old URLs land on Batches.
 *
 * These were four pages; the old URLs redirect here with `?tab=` set (see
 * next.config.js). /batches/[id] is unchanged; /campaigns/[id] redirects here.
 */
export default function OutreachPage() {
  const { isAdmin } = useAuth()

  const tabs = useMemo<TabDefinition[]>(() => [
    { id: 'batches', label: 'Batches', render: () => <BatchesPanel /> },
    { id: 'scheduled', label: 'Scheduled', render: () => <ScheduledPanel /> },
    { id: 'follow-ups', label: 'Follow-ups', render: () => <FollowUpsPanel /> },
    // Admin-only. Left out for a member, so `?tab=email-history` falls back to the first tab.
    ...(isAdmin ? [{ id: 'email-history', label: 'Email History', render: () => <EmailHistoryPanel /> }] : []),
  ], [isAdmin])

  return (
    <DashboardLayout title="Outreach">
      <PageHeader title="Outreach" subtitle="Manage sequences, scheduled emails and follow-ups" />
      <div className="outreach-workspace">
        <TabLayout tabs={tabs} ariaLabel="Outreach sections" storageKey="tabs:outreach" />
      </div>
    </DashboardLayout>
  )
}
