'use client'

/**
 * Admin per-user performance: the Performance tab of the Settings page.
 *
 * A member reaching this sees only their own row — the API refuses a
 * request for anyone else, so hiding the UI is not the only control.
 */
import { Fragment, useState } from 'react'
import useSWR from 'swr'
import { Spinner } from '@/components/ui/Spinner'
import { EmptyState } from '@/components/ui/EmptyState'
import { Button } from '@/components/ui/Button'
import { getPerformance } from '@/lib/client/performance'
import type { UserPerformance } from '@/lib/workflow/types'
import { getMembers, MEMBERS_KEY } from '@/lib/client/workspace'
import { listBatchOptions } from '@/lib/client/batches'
import { useBrands } from '@/lib/context/brand-context'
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
  { key: 'emailsAccepted', label: 'Sent', accent: 'rgb(var(--color-success))' },
  { key: 'delivered', label: 'Delivered' },
  { key: 'opened', label: 'Opened' },
  { key: 'leadsReplied', label: 'Replied', accent: 'rgb(var(--color-success))' },
  { key: 'replyRate', label: 'Reply %' },
]

export function PerformancePanel() {
  const { isAdmin } = useAuth()
  const { selectedId, ready } = useBrands()
  const [userId, setUserId] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [selection, setSelection] = useState({ brand: selectedId, id: '' })
  const batchId = selection.brand === selectedId ? selection.id : ''
  const setBatchId = (id: string) => setSelection({ brand: selectedId, id })
  const [expandedId, setExpandedId] = useState<string | null>(null)

  const { data, isLoading } = useSWR(
    ready ? ['performance', selectedId, userId, from, to, batchId] : null,
    () =>
      getPerformance({
        userId: userId || undefined,
        from: from || undefined,
        to: to || undefined,
        batchId: batchId || undefined,
      }),
  )

  const { data: membersRes } = useSWR(isAdmin ? MEMBERS_KEY : null, getMembers)
  const { data: batchesRes } = useSWR(isAdmin && ready ? ['perf-batches', selectedId] : null, listBatchOptions)

  const rows = data?.data?.rows ?? []
  const error = data?.error ?? null
  const adminView = data?.data?.isAdminView ?? false

  const clearFilters = () => {
    setUserId('')
    setFrom('')
    setTo('')
    setBatchId('')
  }

  return (
    <>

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
            <label htmlFor="perf-batch" className="block text-xs text-muted mb-1">Batch</label>
            <select id="perf-batch" value={batchId} onChange={(e) => setBatchId(e.target.value)} style={{ ...FIELD_STYLE, cursor: 'pointer' }}>
              <option value="">{batchesRes?.error ? 'Could not load batches' : 'All batches'}</option>
              {(batchesRes?.data?.items ?? []).map((c) => (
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
        <EmptyState icon="reports" title="No results" />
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
                <th className="px-3 py-2.5" />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <Fragment key={row.userId}>
                <tr style={{ borderTop: '1px solid rgb(var(--color-border))' }}>
                  <td className="px-4 py-3 sticky left-0 bg-bg2">
                    <span className="block text-ink font-medium whitespace-nowrap">{row.name}</span>
                    <span className="block text-[10px] text-muted">{row.role}{row.mailboxStatus ? ` · Gmail ${String(row.mailboxStatus).toLowerCase()}` : ''}</span>
                  </td>
                  {COLUMNS.map((c) => {
                    const value = row[c.key]
                    return (
                      <td
                        key={c.key}
                        className="px-3 py-3 text-right whitespace-nowrap"
                        style={{ color: c.accent ?? 'rgb(var(--color-ink))' }}
                      >
                        {c.key === 'replyRate' ? `${String(value)}%` : String(value ?? 0)}
                      </td>
                    )
                  })}
                  <td className="px-3 py-3 text-right whitespace-nowrap">
                    <button type="button" onClick={() => setExpandedId(expandedId === row.userId ? null : row.userId)} className="text-accent font-medium">
                      Details {expandedId === row.userId ? '▴' : '▾'}
                    </button>
                  </td>
                </tr>
                {expandedId === row.userId && (
                  <tr>
                    <td colSpan={COLUMNS.length + 2} className="px-4 py-3 text-muted" style={{ borderTop: '1px dashed rgb(var(--color-border))' }}>
                      Via Gmail {row.gmailSent} · Via Resend {row.resendSent} · Bounced {row.bounced} · Failed {row.failed} · Follow-ups {row.pendingFollowUps} · Batches {row.activeBatches}
                    </td>
                  </tr>
                )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}

    </>
  )
}
