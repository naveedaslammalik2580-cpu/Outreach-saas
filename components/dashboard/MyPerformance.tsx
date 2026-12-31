'use client'

import useSWR from 'swr'
import { StatCard } from '@/components/ui/StatCard'
import { StatCardSkeleton } from '@/components/ui/Skeleton'
import { getMyPerformance } from '@/lib/client/performance'
import { OVERVIEW_POLLING } from '@/lib/client/polling'

const pct = (value: number) => `${value.toFixed(1)}%`

/**
 * The dashboard's "My Performance" row, for members.
 *
 * Members lost the team Performance page when it became an admin-only Settings
 * tab; this gives them their own figures back. The request is always for the
 * signed-in user — `/api/performance/me` takes no user parameter — and the
 * SWR cache is already per user and per brand, so the key needs neither.
 * Opens, replies and bounces arrive from outside the browser, so it polls like
 * the rest of the dashboard.
 */
export function MyPerformance() {
  const { data, error, isLoading } = useSWR(
    'my-performance',
    getMyPerformance,
    OVERVIEW_POLLING,
  )
  const figures = data?.data
  const loadError = error ? 'Failed to load your performance.' : data?.error ?? null

  return (
    <section aria-labelledby="my-performance-heading" className="mt-8">
      <h2 id="my-performance-heading" className="text-lg font-semibold tracking-tight text-ink mb-3">My Performance</h2>

      {loadError && <p role="alert" className="text-danger text-sm">{loadError}</p>}

      {isLoading && (
        <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}>
          {Array.from({ length: 6 }).map((_, i) => <StatCardSkeleton key={i} />)}
        </div>
      )}

      {figures && (
        <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}>
          <StatCard label="Emails Sent" value={figures.emailsSent} accentColor="rgb(var(--color-gold))" />
          <StatCard
            label="Emails Opened"
            value={figures.opened}
            subtext={`${pct(figures.openRate)} of delivered emails`}
            accentColor="rgb(var(--color-success))"
          />
          <StatCard
            label="Links Clicked"
            value={figures.clicked}
            subtext={`${pct(figures.clickRate)} of delivered emails`}
            accentColor="rgb(var(--color-success))"
          />
          <StatCard
            label="Replies Received"
            value={figures.replied}
            subtext={`${pct(figures.replyRate)} of leads contacted`}
            accentColor="rgb(var(--color-success))"
          />
          <StatCard label="Follow-ups Sent" value={figures.followUpsSent} accentColor="rgb(var(--color-gold))" />
          <StatCard
            label="Bounce Rate"
            value={pct(figures.bounceRate)}
            subtext={`${figures.bounced} bounced`}
            accentColor="rgb(var(--color-danger))"
          />
        </div>
      )}
    </section>
  )
}
