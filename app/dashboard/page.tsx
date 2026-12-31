'use client'

import { useState } from 'react'
import useSWR from 'swr'
import Link from 'next/link'
import { DashboardLayout } from '@/components/layout/DashboardLayout'
import { PageHeader } from '@/components/ui/PageHeader'
import { StatCardSkeleton } from '@/components/ui/Skeleton'
import { RecentActivity } from '@/components/activity/RecentActivity'
import { MyPerformance } from '@/components/dashboard/MyPerformance'
import { MyTasksPanel } from '@/components/followups/MyTasksPanel'
import { useAuth } from '@/lib/context/auth-context'
import { useBrands } from '@/lib/context/brand-context'
import { getUserMetrics, getAdminOverview } from '@/lib/client/metrics'
import type { UserMetrics, AdminOverview } from '@/lib/db/types'
import { OVERVIEW_POLLING } from '@/lib/client/polling'

const stages = [
  ['NEW', 'New', '#8462e5'],
  ['CONTACTED', 'Contacted', '#4338ca'],
  ['REPLIED', 'Replied', '#0d9488'],
  ['MEETING', 'Meeting', '#e9a620'],
  ['CLOSED', 'Closed', '#64748b'],
] as const
const number = new Intl.NumberFormat('en-US')
const panel = 'min-w-0 rounded-2xl border border-border bg-bg2 p-5 shadow-sm'
const shortcut = 'rounded-lg bg-white/10 px-3 py-2 text-sm font-medium ring-1 ring-inset ring-white/20 hover:bg-white/20 focus-visible:outline-white'

function Rate({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <div>
      <div className="flex justify-between text-sm text-muted">
        {label}<span className="font-semibold tabular-nums text-ink">{value.toFixed(1)}%</span>
      </div>
      <div aria-hidden="true" className="mt-2 h-1.5 rounded-full bg-bg3">
        <div className="h-full rounded-full" style={{ width: `${Math.min(value, 100)}%`, background: color }} />
      </div>
    </div>
  )
}

function MetricsContent({ metrics, admin }: { metrics: UserMetrics; admin?: AdminOverview }) {
  const total = stages.reduce((sum, [key]) => sum + metrics.leadsPerStage[key], 0)
  return (
    <div className="mt-4 grid gap-4 lg:grid-cols-2">
      <section className={panel}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">Lead pipeline</h2>
          <Link href="/leads" className="text-sm font-medium text-accent hover:underline">View leads →</Link>
        </div>
        <p className="my-4 text-sm text-muted"><strong className="mr-2 text-3xl tracking-tight text-ink">{number.format(metrics.totalLeads)}</strong>Total leads</p>
        {total ? (
          <>
            <div aria-hidden="true" className="mb-5 flex h-3 overflow-hidden rounded-full">
              {stages.map(([key, , color]) => (
                <span key={key} style={{ flex: metrics.leadsPerStage[key], background: color }} />
              ))}
            </div>
            <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2 md:grid-cols-1 lg:grid-cols-2">
              {stages.map(([key, label, color]) => (
                <div key={key} className="flex items-center justify-between gap-1">
                  <dt className="flex items-center gap-2 text-muted"><span className="size-2 rounded-full" style={{ background: color }} />{label}</dt>
                  <dd className="font-semibold tabular-nums">{number.format(metrics.leadsPerStage[key])}</dd>
                </div>
              ))}
            </dl>
          </>
        ) : (
          <div className="rounded-xl bg-bg3 p-4 text-sm">
            <p className="mb-3 font-medium">Start with one lead or import a list.</p>
            <div className="flex flex-wrap gap-4 font-semibold text-accent">
              <Link href="/leads" className="hover:underline">Add a lead →</Link>
              <Link href="/outreach?tab=batches" className="hover:underline">Import leads →</Link>
            </div>
          </div>
        )}
      </section>
      <section className={panel}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">Email engagement</h2>
          <Link href="/outreach?tab=scheduled" className="text-sm font-medium text-accent hover:underline">Scheduled →</Link>
        </div>
        <p className="my-4 text-sm text-muted"><strong className="mr-2 text-3xl tracking-tight text-ink">{number.format(metrics.totalEmailsSent)}</strong>Emails sent</p>
        {metrics.totalEmailsSent ? (
          <div className="space-y-3">
            <Rate label="Open Rate" value={metrics.openRate} color="#7040ce" />
            <Rate label="Click Rate" value={metrics.clickRate} color="#4338ca" />
            <Rate label="Reply Rate" value={metrics.replyRate} color="#0d9488" />
            <p className="text-xs text-muted">Opens, clicks and unique replying leads per 100 delivered emails.</p>
          </div>
        ) : (
          <div className="rounded-xl bg-bg3 p-4 text-sm">
            <p className="mb-3 font-medium">Check your sender before your first email.</p>
            <Link href="/resources?tab=senders" className="font-semibold text-accent hover:underline">Manage mailboxes →</Link>
          </div>
        )}
      </section>
      {admin && (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl border border-border bg-bg2 px-5 py-3 text-sm text-muted lg:col-span-2">
          <Link href="/settings?tab=performance" className="font-semibold text-accent hover:underline">Team performance →</Link>
          <span>Workspace users <b className="text-ink">{admin.totalUsers}</b></span>
          <span>Bounce rate <b className="text-ink">{admin.totalEmailsSent ? admin.bounceRate.toFixed(1) + '%' : '—'}</b></span>
          {admin.topPerformer && <span className="break-all">Most emails sent <b className="text-ink">{admin.topPerformer.name} · {number.format(admin.topPerformer.emailCount)}</b></span>}
        </div>
      )}
    </div>
  )
}

export default function DashboardPage() {
  const { user, isAdmin } = useAuth()
  const { activeBrand, selectedId } = useBrands()
  const [taskTab, setTaskTab] = useState<'pending' | 'completed'>('pending')
  const { data: metricsData, error, isLoading, isValidating, mutate } = useSWR(
    ['metrics', isAdmin ? 'admin' : 'member'],
    () => (isAdmin ? getAdminOverview() : getUserMetrics()),
    OVERVIEW_POLLING,
  )
  const metrics = metricsData?.data
  const name = user?.name.trim().split(/\s+/)[0]

  return (
    <DashboardLayout title="Dashboard">
      <PageHeader title="Dashboard" />
      <div className="mx-auto max-w-7xl">
        <section className="relative isolate overflow-hidden rounded-2xl bg-gradient-to-r from-[#211d4d] to-[#503298] p-5 text-white shadow-sm sm:p-6">
          <svg aria-hidden="true" viewBox="0 0 320 190" className="absolute -right-6 -top-3 -z-10 hidden h-52 opacity-70 xl:block">
            <circle cx="210" cy="94" r="119" fill="none" stroke="#ffffff28" />
            <circle cx="210" cy="94" r="83" fill="#ffffff08" stroke="#ffffff28" />
            <path d="M0 164Q155 191 164 132C170 85 104 117 144 143Q177 163 209 95" fill="none" stroke="white" strokeDasharray="5 6" />
            <path d="M157 74L262 36 224 130 207 91Z" fill="#ffc740" />
            <path d="M207 91L262 36 195 86Z" fill="#fff1be" />
          </svg>
          <p className="truncate text-xs font-semibold uppercase tracking-widest text-amber-300">{isAdmin ? 'Team overview' : 'Personal overview'} · {selectedId === 'all' ? 'All brands' : activeBrand?.name || 'No brand selected'} · All time</p>
          <h2 className="my-3 break-words text-2xl font-semibold tracking-tight sm:text-3xl xl:max-w-[70%]">Welcome back{name ? ', ' + name : ''}</h2>
          <nav aria-label="Dashboard shortcuts" className="flex flex-wrap gap-2">
            <Link href="/outreach?tab=batches" className="rounded-lg bg-amber-400 px-4 py-2 text-sm font-semibold text-[#211d4d] hover:bg-amber-300 focus-visible:outline-white">Open batches →</Link>
            <Link href="/replies" className={shortcut}>Replies</Link>
            <Link href="/resources?tab=senders" className={shortcut}>Mailboxes</Link>
            <a href="#tasks" onClick={() => setTaskTab('pending')} className={shortcut}>Tasks{metrics ? ' · ' + number.format(metrics.followUpsDue) + ' due' : ''}</a>
          </nav>
          {metrics && metrics.followUpsOverdue > 0 && (
            <p className="mt-3 text-sm text-amber-200">Includes {number.format(metrics.followUpsOverdue)} due before today.</p>
          )}
        </section>
        {isLoading && <div aria-label="Loading overview" className="mt-4 grid gap-4 lg:grid-cols-2"><StatCardSkeleton /><StatCardSkeleton /></div>}
        {(error || metricsData?.error) && (
          <div role="alert" className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-border bg-bg2 p-4 text-sm">
            {metrics ? 'Could not refresh the overview. Showing previous figures.' : 'Could not load the overview.'}
            <button type="button" disabled={isValidating} onClick={() => void mutate()} className="font-semibold text-accent hover:underline">Retry</button>
          </div>
        )}
        {metrics && <MetricsContent metrics={metrics} admin={isAdmin ? metrics as AdminOverview : undefined} />}
        <MyTasksPanel tab={taskTab} setTab={setTaskTab} isAdmin={isAdmin} refreshMetrics={() => void mutate()} />
        {!isAdmin && <MyPerformance />}
        <RecentActivity />
      </div>
    </DashboardLayout>
  )
}
