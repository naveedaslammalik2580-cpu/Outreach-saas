'use client'

import { DashboardLayout } from '@/components/layout/DashboardLayout'
import { PageHeader } from '@/components/ui/PageHeader'
import { TabLayout, type TabDefinition } from '@/components/ui/TabLayout'
import { TemplatesPanel } from '@/components/templates/TemplatesPanel'
import { SenderAccountsPanel } from '@/components/sender-accounts/SenderAccountsPanel'
import { SignaturesPanel } from '@/components/signatures/SignaturesPanel'

/**
 * Templates, sender accounts and email signatures, one tab each.
 *
 * These were three pages; the old URLs redirect here with `?tab=` set (see
 * next.config.js).
 */
const TABS: TabDefinition[] = [
  { id: 'templates', label: 'Templates', render: () => <TemplatesPanel /> },
  { id: 'senders', label: 'Mailboxes', render: () => <SenderAccountsPanel /> },
  { id: 'signatures', label: 'Signatures', render: () => <SignaturesPanel /> },
]

export default function ResourcesPage() {
  return (
    <DashboardLayout title="Email tools">
      <PageHeader title="Email tools" subtitle="Email templates, sender accounts and signatures" />
      <TabLayout tabs={TABS} ariaLabel="Resource sections" storageKey="tabs:resources" />
    </DashboardLayout>
  )
}
