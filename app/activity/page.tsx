'use client'

import useSWR from 'swr'
import { format } from 'date-fns'
import { DashboardLayout } from '@/components/layout/DashboardLayout'
import { PageHeader } from '@/components/ui/PageHeader'
import { EmptyState } from '@/components/ui/EmptyState'
import { ActivityRowSkeleton } from '@/components/ui/Skeleton'
import { apiRequest } from '@/lib/client/api'
import { API_ROUTES } from '@/lib/api/routes'

interface ActivityEntry {
  id: string
  action: string
  description: string
  createdAt: string
  user?: { name: string }
}

export default function ActivityPage() {
  const { data, isLoading, error } = useSWR('activity', () =>
    apiRequest<ActivityEntry[]>('GET', `${API_ROUTES.activity}?limit=50`),
  )

  const entries = data?.data ?? []

  return (
    <DashboardLayout title="Activity">
      <PageHeader title="Activity Log" subtitle="Recent workspace activity" />

      {error && <p className="text-danger text-sm mb-4">Failed to load activity.</p>}

      {isLoading && (
        <div className="bg-[#111118] border border-[rgba(255,255,255,0.07)] rounded-card divide-y divide-[rgba(255,255,255,0.05)]">
          {Array.from({ length: 6 }).map((_, i) => <ActivityRowSkeleton key={i} />)}
        </div>
      )}

      {!isLoading && !error && entries.length === 0 && (
        <EmptyState
          icon="📋"
          title="No activity yet"
          description="Actions like sending campaigns, creating leads, and adding members will appear here."
        />
      )}

      {!isLoading && !error && entries.length > 0 && (
        <div className="bg-[#111118] border border-[rgba(255,255,255,0.07)] rounded-card divide-y divide-[rgba(255,255,255,0.05)]">
          {entries.map((entry) => (
            <div key={entry.id} className="px-4 sm:px-6 py-4 flex flex-col sm:flex-row items-start gap-3 sm:gap-4">
              <div className="w-8 h-8 rounded-lg bg-[rgba(79,142,247,0.1)] flex items-center justify-center text-accent text-sm flex-shrink-0">
                ◆
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-[#f0f0f8]">{entry.action}</p>
                <p className="text-xs text-muted mt-0.5">{entry.description}</p>
                {entry.user && (
                  <p className="text-[11px] text-muted mt-1">by {entry.user.name}</p>
                )}
              </div>
              <span className="text-xs text-muted font-mono flex-shrink-0 sm:ml-auto">
                {format(new Date(entry.createdAt), 'MMM d, HH:mm')}
              </span>
            </div>
          ))}
        </div>
      )}
    </DashboardLayout>
  )
}
