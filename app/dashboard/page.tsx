'use client'

import { useState } from 'react'
import useSWR from 'swr'
import Link from 'next/link'
import { DashboardLayout } from '@/components/layout/DashboardLayout'
import { StatCard } from '@/components/ui/StatCard'
import { StatCardSkeleton } from '@/components/ui/Skeleton'
import { useAuth } from '@/lib/context/auth-context'
import { getUserMetrics, getAdminMetrics } from '@/lib/client/metrics'
import { OnboardingChecklist, type OnboardingStep } from '@/components/dashboard/OnboardingChecklist'
import { apiRequest } from '@/lib/client/api'
import { API_ROUTES } from '@/lib/api/routes'
import type { UserMetrics, AdminMetrics } from '@/lib/db/types'

// Stage colors — brand-aware but semantically distinct
const STAGE_COLORS: Record<string, string> = {
  NEW: '#F4B41E',
  CONTACTED: '#60A5FA',
  REPLIED: '#34D399',
  MEETING: '#A78BFA',
  CLOSED: '#A9A4CE',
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
      {/* KPI cards — all 7 cards, clickable */}
      <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}>
        <Link href="/leads" className="block">
          <StatCard label="Total Leads" value={metrics.totalLeads} accentColor="#F4B41E" />
        </Link>
        <Link href="/campaigns" className="block">
          <StatCard label="Emails Sent" value={metrics.totalEmailsSent} accentColor="#F4B41E" />
        </Link>
        <StatCard label="Open Rate" value={`${metrics.openRate.toFixed(1)}%`} accentColor="#34D399" />
        <StatCard label="Reply Rate" value={`${metrics.replyRate.toFixed(1)}%`} accentColor="#34D399" />
        <StatCard label="Click Rate" value={`${metrics.clickRate.toFixed(1)}%`} accentColor="#FFC633" />
        <Link href="/followups" className="block">
          <StatCard label="Follow-ups Due" value={metrics.followUpsDue ?? 0} accentColor="#F4B41E" />
        </Link>
        <Link href="/followups" className="block">
          <StatCard
            label="Follow-ups Overdue"
            value={metrics.followUpsOverdue ?? 0}
            accentColor="#F87171"
            trend={(metrics.followUpsOverdue ?? 0) > 0 ? 'down' : 'neutral'}
          />
        </Link>
      </div>

      {/* Leads by Stage */}
      <div className="bg-bg2 border border-[#353071] rounded-card p-6">
        <h2 className="text-base font-bold tracking-tight text-[#F2F1FA] mb-5">Leads by Stage</h2>
        {totalLeads === 0 ? (
          <p className="text-sm text-muted py-4 text-center">
            No leads yet — add or import your first lead to see pipeline data.
          </p>
        ) : (
          <div className="space-y-4">
            {leadsPerStage.map(([stage, count]) => {
              const pct = totalLeads > 0 ? (count / totalLeads) * 100 : 0
              const color = STAGE_COLORS[stage] ?? '#A9A4CE'
              return (
                <div key={stage}>
                  <div className="flex justify-between text-[12px] mb-1.5">
                    <span className="text-muted uppercase tracking-wider font-mono">{stage}</span>
                    <span className="font-mono text-[#F2F1FA]">{count}</span>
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
        <div className="bg-bg2 border border-[#353071] rounded-card p-6">
          <h2 className="text-base font-bold tracking-tight text-[#F2F1FA] mb-5">Workspace (Admin)</h2>
          <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}>
            <StatCard label="Total Users" value={adminMetrics.totalUsers ?? 0} accentColor="#F4B41E" />
            <StatCard label="Bounce Rate" value={`${(adminMetrics.bounceRate ?? 0).toFixed(1)}%`} accentColor="#F87171" />
            <StatCard
              label="Top Performer"
              value={adminMetrics.topPerformer?.name ?? '—'}
              subtext={
                adminMetrics.topPerformer
                  ? `${adminMetrics.topPerformer.emailCount} email${adminMetrics.topPerformer.emailCount === 1 ? '' : 's'}`
                  : undefined
              }
              accentColor="#34D399"
            />
          </div>
        </div>
      )}
    </div>
  )
}

export default function DashboardPage() {
  const { user, isAdmin } = useAuth()
  const [bannerDismissed, setBannerDismissed] = useState(false)

  const { data: metricsData, error: metricsError, isLoading } = useSWR(
    'user-metrics',
    () => getUserMetrics(),
    { refreshInterval: 60000 },
  )

  const { data: adminData } = useSWR(
    isAdmin ? 'admin-metrics' : null,
    () => getAdminMetrics(),
    { refreshInterval: 60000 },
  )

  const { data: onboardingData } = useSWR(
    'onboarding',
    () => apiRequest<OnboardingStep[]>('GET', API_ROUTES.onboarding),
  )

  const showVerifyBanner = user && !user.emailVerified && !bannerDismissed

  return (
    <DashboardLayout title="Dashboard">
      {showVerifyBanner && (
        <div className="flex items-start justify-between gap-3 mb-4 px-4 py-3 bg-[rgba(244,180,30,0.1)] border border-[rgba(244,180,30,0.25)] rounded-lg text-sm text-accent">
          <span>
            Please verify your email address. Check your inbox for the verify link, or visit{' '}
            <Link href="/verify-email" className="underline hover:text-[#F2F1FA]">
              /verify-email
            </Link>
            .
          </span>
          <button
            onClick={() => setBannerDismissed(true)}
            className="shrink-0 text-accent hover:text-[#F2F1FA] text-lg leading-none"
            aria-label="Dismiss"
          >
            ×
          </button>
        </div>
      )}
      {isLoading && (
        <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}>
          {Array.from({ length: 7 }).map((_, i) => <StatCardSkeleton key={i} />)}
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
      {onboardingData?.data && onboardingData.data.length > 0 && (
        <OnboardingChecklist steps={onboardingData.data} />
      )}
      {metricsData?.data && (
        <MetricsContent
          metrics={metricsData.data}
          isAdmin={isAdmin}
          adminMetrics={adminData?.data}
        />
      )}
    </DashboardLayout>
  )
}
