'use client'

import { useState } from 'react'
import { useSWRConfig } from 'swr'
import { DashboardLayout } from '@/components/layout/DashboardLayout'
import { PageHeader } from '@/components/ui/PageHeader'
import { MyTasksPanel } from '@/components/followups/MyTasksPanel'
import { useAuth } from '@/lib/context/auth-context'

export default function TasksPage() {
  const { isAdmin } = useAuth()
  const [tab, setTab] = useState<'pending' | 'completed'>('pending')
  const { mutate } = useSWRConfig()
  return (
    <DashboardLayout title="Tasks">
      <PageHeader title="Tasks" />
      <div className="mx-auto max-w-5xl">
        <p className="text-sm text-muted">Manual reminders for {isAdmin ? 'your team' : 'you'}. Automated follow-ups run in Outreach.</p>
        <MyTasksPanel tab={tab} setTab={setTab} isAdmin={isAdmin} refreshMetrics={() => void mutate('today')} />
      </div>
    </DashboardLayout>
  )
}
