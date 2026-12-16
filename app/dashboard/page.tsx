'use client'

import useSWR from 'swr'
import Link from 'next/link'
import { DashboardLayout } from '@/components/layout/DashboardLayout'
import { PageHeader } from '@/components/ui/PageHeader'
import { StatCard } from '@/components/ui/StatCard'
import { StatCardSkeleton } from '@/components/ui/Skeleton'
import { RecentActivity } from '@/components/activity/RecentActivity'
import { MyPerformance } from '@/components/dashboard/MyPerformance'
import { MyTasksPanel } from '@/components/followups/MyTasksPanel'
import { useAuth } from '@/lib/context/auth-context'
import { getUserMetrics, getAdminMetrics } from '@/lib/client/metrics'
import type { UserMetrics, AdminMetrics } from '@/lib/db/types'
import { STATUS_POLLING } from '@/lib/client/polling'

// Stage colors — brand-aware but semantically distinct
const STAGE_COLORS: Record<string, string> = {
  NEW: 'rgb(var(--color-gold))',
  CONTACTED: 'rgb(var(--color-accent))',
  REPLIED: 'rgb(var(--color-success))',
  MEETING: 'rgb(var(--color-accent))',
  CLOSED: 'rgb(var(--color-muted))',
}

function MetricsContent({ metrics, isAdmin, adminMetrics }: {
  metrics: UserMetrics
  isAdmin: boolean
  adminMetrics?: AdminMetrics | null
}) {
  const leadsPerStage = Object.entries(metrics.leadsPerStage) as [string, number][]
  const totalLeads = leadsPerStage.reduce((sum, [, v]) => sum + v, 0)

  return (
    <div className="space-y-8">
      {/* KPI cards. No Click Rate: nothing records clicks (no tracked links and
          no provider click events), so it could only ever read 0.0%. */}
      <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-3">
        <Link href="/leads" className="block h-full">
          <StatCard label="Total Leads" value={metrics.totalLeads} accentColor="rgb(var(--color-gold))" compact />
        </Link>
        <Link href="/outreach?tab=campaigns" className="block h-full">
          <StatCard label="Emails Sent" value={metrics.totalEmailsSent} accentColor="rgb(var(--color-gold))" compact />
        </Link>
        <StatCard label="Open Rate" value={`${metrics.openRate.toFixed(1)}%`} accentColor="rgb(var(--color-success))" compact />
        <StatCard label="Reply Rate" value={`${metrics.replyRate.toFixed(1)}%`} accentColor="rgb(var(--color-success))" compact />
        <Link href="/outreach?tab=follow-ups" className="block h-full">
          <StatCard label="Follow-ups Due" value={metrics.followUpsDue ?? 0} accentColor="rgb(var(--color-gold))" compact />
        </Link>
        <Link href="/outreach?tab=follow-ups" className="block h-full">
          <StatCard
            label="Follow-ups Overdue"
            value={metrics.followUpsOverdue ?? 0}
            accentColor="rgb(var(--color-danger))"
            trend={(metrics.followUpsOverdue ?? 0) > 0 ? 'down' : 'neutral'}
            compact
          />
        </Link>
      </div>

      {/* Leads by Stage */}
      <div className="bg-bg2 border border-border rounded-card p-6">
        <h2 className="text-lg font-semibold tracking-tight text-ink mb-5">Leads by Stage</h2>
        {totalLeads === 0 ? (
          <p className="text-sm text-muted py-4 text-center">
            No leads yet — add or import your first lead to see pipeline data.
          </p>
        ) : (
          <div className="space-y-4">
            {leadsPerStage.map(([stage, count]) => {
              const pct = totalLeads > 0 ? (count / totalLeads) * 100 : 0
              const color = STAGE_COLORS[stage] ?? 'rgb(var(--color-muted))'
              return (
                <div key={stage}>
                  <div className="flex justify-between text-xs mb-1.5">
                    <span className="text-muted uppercase tracking-wider font-mono">{stage}</span>
                    <span className="font-mono text-ink">{count}</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-bg3 overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-500"
                      style={{ width: `${pct}%`, backgroundColor: color }}
                    />
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Admin section */}
      {isAdmin && adminMetrics && (
        <div className="bg-bg2 border border-border rounded-card p-6">
          <h2 className="text-lg font-semibold tracking-tight text-ink mb-5">Workspace (Admin)</h2>
          <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}>
            <StatCard label="Total Users" value={adminMetrics.totalUsers ?? 0} accentColor="rgb(var(--color-gold))" />
            <StatCard label="Bounce Rate" value={`${(adminMetrics.bounceRate ?? 0).toFixed(1)}%`} accentColor="rgb(var(--color-danger))" />
            <StatCard
              label="Top Performer"
              value={adminMetrics.topPerformer?.name ?? '—'}
              subtext={
                adminMetrics.topPerformer
                  ? `${adminMetrics.topPerformer.emailCount} email${adminMetrics.topPerformer.emailCount === 1 ? '' : 's'}`
                  : undefined
              }
              accentColor="rgb(var(--color-success))"
            />
          </div>
        </div>
      )}
    </div>
  )
}

export default function DashboardPage() {
  const { isAdmin } = useAuth()

  // One request, polled once a minute. `/api/metrics` already answers an admin
  // with the admin figures (a superset of the member figures), so the page used
  // to fetch — and poll — the same endpoint twice under two keys. The admin view
  // now reads the same response.
  const { data: metricsData, error: metricsError, isLoading } = useSWR(
    ['metrics', isAdmin ? 'admin' : 'member'],
    () => (isAdmin ? getAdminMetrics() : getUserMetrics()),
    STATUS_POLLING,
  )
  const adminData = isAdmin ? (metricsData as { data?: AdminMetrics | null } | undefined) : undefined

  // The "please verify your email" banner that used to sit here has been
  // removed at the product's request. Verification itself is untouched: the
  // registration mail, the token, `/verify-email` and `/api/auth/verify-email`
  // all still work, and any rule that gates an action on `emailVerified` still
  // gates it. Only the persistent notice inside the signed-in app is gone.
  return (
    <DashboardLayout title="Dashboard">
      <PageHeader title="Dashboard" subtitle={isAdmin ? 'Your workspace at a glance' : 'Your outreach at a glance'} />
      {isLoading && (
        <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-3">
          {Array.from({ length: 6 }).map((_, i) => <StatCardSkeleton key={i} />)}
        </div>
      )}
      {metricsError && (
        <div className="text-center py-20 text-danger text-sm">
          Failed to load metrics. Please refresh.
        </div>
      )}
      {metricsData?.error && (
        <div className="text-center py-20 text-danger text-sm">{metricsData.error}</div>
      )}
      {metricsData?.data && (
        <MetricsContent
          metrics={metricsData.data}
          isAdmin={isAdmin}
          adminMetrics={adminData?.data}
        />
      )}
      {/* Below the metrics, and independent of them: each has its own request,
          so one failing does not hide the others. Members get their own
          figures here; admins have the full team table in Settings. */}
      <MyTasksPanel />
      {!isAdmin && <MyPerformance />}
      <RecentActivity />
    </DashboardLayout>
  )
}
