'use client'

/**
 * Admin per-user performance: the Performance tab of the Settings page.
 *
 * A member reaching this sees only their own row — the API refuses a
 * request for anyone else, so hiding the UI is not the only control.
 */
import { useState } from 'react'
import useSWR from 'swr'
import { TabPanelHeader } from '@/components/ui/TabLayout'
import { Spinner } from '@/components/ui/Spinner'
import { EmptyState } from '@/components/ui/EmptyState'
import { Button } from '@/components/ui/Button'
import { getPerformance } from '@/lib/client/performance'
import type { UserPerformance } from '@/lib/workflow/types'
import { getMembers, MEMBERS_KEY } from '@/lib/client/workspace'
import { listCampaigns } from '@/lib/client/campaigns'
import { useAuth } from '@/lib/context/auth-context'

const FIELD_STYLE: React.CSSProperties = {
  background: 'rgb(var(--color-bg2))',
  border: '1px solid rgb(var(--color-border))',
  color: 'rgb(var(--color-ink))',
  borderRadius: '0.5rem',
  padding: '0.4rem 0.6rem',
  fontSize: '12px',
}

// Keys are checked against the API row, so a renamed field fails the typecheck
// instead of rendering "undefined".
const COLUMNS: Array<{ key: keyof UserPerformance; label: string; accent?: string }> = [
  { key: 'leadsOwned', label: 'Leads' },
  { key: 'emailsAttempted', label: 'Attempted' },
  { key: 'emailsAccepted', label: 'Emails sent', accent: 'rgb(var(--color-success))' },
  { key: 'gmailSent', label: 'via Gmail' },
  { key: 'brevoSent', label: 'via Brevo' },
  { key: 'resendSent', label: 'via Resend' },
  { key: 'mailboxStatus', label: 'Gmail mailbox' },
  { key: 'uniqueLeadsContacted', label: 'Leads contacted' },
  { key: 'delivered', label: 'Delivered' },
  { key: 'opened', label: 'Opened' },
  { key: 'leadsReplied', label: 'Replied', accent: 'rgb(var(--color-success))' },
  { key: 'replyRate', label: 'Reply %' },
  { key: 'bounced', label: 'Bounced', accent: 'rgb(var(--color-warning))' },
  { key: 'failed', label: 'Failed', accent: 'rgb(var(--color-danger))' },
  { key: 'pendingFollowUps', label: 'Follow-ups' },
  { key: 'activeBatches', label: 'Batches' },
  { key: 'activeCampaigns', label: 'Campaigns' },
]

export function PerformancePanel() {
  const { isAdmin } = useAuth()
  const [userId, setUserId] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [campaignId, setCampaignId] = useState('')

  const { data, isLoading } = useSWR(
    ['performance', userId, from, to, campaignId],
    () =>
      getPerformance({
        userId: userId || undefined,
        from: from || undefined,
        to: to || undefined,
        campaignId: campaignId || undefined,
      }),
  )

  const { data: membersRes } = useSWR(isAdmin ? MEMBERS_KEY : null, getMembers)
  const { data: campaignsRes } = useSWR(isAdmin ? 'perf-campaigns' : null, () =>
    listCampaigns(1, 100),
  )

  const rows = data?.data?.rows ?? []
  const error = data?.error ?? null
  const adminView = data?.data?.isAdminView ?? false

  const clearFilters = () => {
    setUserId('')
    setFrom('')
    setTo('')
    setCampaignId('')
  }

  return (
    <>
      <TabPanelHeader
        subtitle={
          adminView
            ? 'Per-user outreach results across this workspace'
            : 'Your own outreach results'
        }
      />

      {adminView && (
        <div className="flex flex-wrap items-end gap-2 mb-4">
          <div>
            <label htmlFor="perf-user" className="block text-xs text-muted mb-1">User</label>
            <select id="perf-user" value={userId} onChange={(e) => setUserId(e.target.value)} style={{ ...FIELD_STYLE, cursor: 'pointer' }}>
              <option value="">All users</option>
              {(membersRes?.data ?? []).map((m) => (
                <option key={m.id} value={m.id}>{m.name}</option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="perf-from" className="block text-xs text-muted mb-1">From</label>
            <input id="perf-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} style={FIELD_STYLE} />
          </div>

          <div>
            <label htmlFor="perf-to" className="block text-xs text-muted mb-1">To</label>
            <input id="perf-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} style={FIELD_STYLE} />
          </div>

          <div>
            <label htmlFor="perf-campaign" className="block text-xs text-muted mb-1">Campaign</label>
            <select id="perf-campaign" value={campaignId} onChange={(e) => setCampaignId(e.target.value)} style={{ ...FIELD_STYLE, cursor: 'pointer' }}>
              <option value="">All campaigns</option>
              {(campaignsRes?.data?.items ?? []).map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </div>

          <Button variant="ghost" onClick={clearFilters}>Clear</Button>
        </div>
      )}

      {isLoading ? (
        <div className="flex justify-center py-16" role="status" aria-label="Loading performance">
          <Spinner />
        </div>
      ) : error ? (
        <div
          role="alert"
          className="p-4 rounded-lg text-xs text-danger"
          style={{ background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.3)' }}
        >
          {error}
        </div>
      ) : rows.length === 0 ? (
        <EmptyState icon="📊" title="No results" description="No activity matched these filters." />
      ) : (
        <div className="rounded-xl border border-border bg-bg2 overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr
                className="text-left"
                style={{
                  borderBottom: '1px solid rgb(var(--color-border))',
                  background: 'rgb(var(--color-border))',
                }}
              >
                <th className="text-left px-4 py-2.5 text-xs font-medium uppercase tracking-wide text-muted sticky left-0 bg-bg2">User</th>
                {COLUMNS.map((c) => (
                  <th key={c.key} className="px-3 py-2.5 text-xs font-medium uppercase tracking-wide text-muted whitespace-nowrap text-right">
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.userId} style={{ borderTop: '1px solid rgb(var(--color-border))' }}>
                  <td className="px-4 py-3 sticky left-0 bg-bg2">
                    <span className="block text-ink font-medium whitespace-nowrap">{row.name}</span>
                    <span className="block text-[10px] text-muted font-mono">{row.role}</span>
                  </td>
                  {COLUMNS.map((c) => {
                    const value = row[c.key]
                    return (
                      <td
                        key={c.key}
                        className="px-3 py-3 text-right whitespace-nowrap"
                        style={{ color: c.accent ?? 'rgb(var(--color-ink))' }}
                      >
                        {c.key === 'replyRate' ? `${String(value)}%` : String(value ?? (c.key === 'mailboxStatus' ? '—' : 0))}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <p className="text-xs text-muted mt-4">
        “Attempted” counts every dispatch; “Sent” counts only messages the
        provider accepted. In mock mode these figures come from simulated sends.
      </p>
    </>
  )
}
