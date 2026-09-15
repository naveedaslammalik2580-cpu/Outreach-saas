'use client'

import { useState } from 'react'
import Link from 'next/link'
import type { Route } from 'next'
import useSWR from 'swr'
import { formatDistanceToNow } from 'date-fns'
import { DashboardLayout } from '@/components/layout/DashboardLayout'
import { PageHeader } from '@/components/ui/PageHeader'
import { Spinner } from '@/components/ui/Spinner'
import { EmptyState } from '@/components/ui/EmptyState'
import { Pagination } from '@/components/ui/Pagination'
import { BatchStateBadge } from '@/components/batches/BatchStateBadge'
import { listBatches } from '@/lib/client/batches'
import { getMembers, MEMBERS_KEY } from '@/lib/client/workspace'
import { useAuth } from '@/lib/context/auth-context'
import { BATCH_STATES } from '@/lib/workflow/types'

const SELECT_STYLE: React.CSSProperties = {
  background: 'rgb(var(--color-bg2))',
  border: '1px solid rgb(var(--color-border))',
  color: 'rgb(var(--color-ink))',
  borderRadius: '0.5rem',
  padding: '0.4rem 0.6rem',
  fontSize: '14px',
  cursor: 'pointer',
  minHeight: '2.25rem',
}

export default function BatchesPage() {
  const { isAdmin } = useAuth()
  const [page, setPage] = useState(1)
  const [state, setState] = useState('')
  const [userId, setUserId] = useState('')

  const { data, isLoading } = useSWR(['batches', page, state, userId], () =>
    listBatches({ page, limit: 20, state: state || undefined, userId: userId || undefined }),
  )
  const { data: membersRes } = useSWR(isAdmin ? MEMBERS_KEY : null, getMembers)

  const batches = data?.data?.items ?? []
  const pagination = data?.data?.pagination
  const error = data?.error ?? null

  return (
    <DashboardLayout title="Batches">
      <PageHeader
        title="Automation batches"
        subtitle="Imported leads become a batch you review, approve and schedule"
      />

      <div className="flex flex-wrap gap-2 mb-4">
        <select
          aria-label="Filter by state"
          value={state}
          onChange={(e) => { setState(e.target.value); setPage(1) }}
          style={SELECT_STYLE}
        >
          <option value="">All states</option>
          {BATCH_STATES.map((s) => (
            <option key={s} value={s}>{s.replace(/_/g, ' ').toLowerCase()}</option>
          ))}
        </select>

        {isAdmin && (
          <select
            aria-label="Filter by user"
            value={userId}
            onChange={(e) => { setUserId(e.target.value); setPage(1) }}
            style={SELECT_STYLE}
          >
            <option value="">All users</option>
            {(membersRes?.data ?? []).map((m) => (
              <option key={m.id} value={m.id}>{m.name}</option>
            ))}
          </select>
        )}
      </div>

      {isLoading ? (
        <div className="flex justify-center py-16" role="status" aria-label="Loading batches">
          <Spinner />
        </div>
      ) : error ? (
        <div role="alert" className="p-4 rounded-lg text-xs text-danger"
          style={{ background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.3)' }}>
          {error}
        </div>
      ) : batches.length === 0 ? (
        <EmptyState
          icon="🗂"
          title="No batches yet"
          description="Import leads from an Excel workbook to create your first review batch."
        />
      ) : (
        <div className="rounded-xl border border-border bg-bg2 overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left" style={{ borderBottom: '1px solid rgb(var(--color-border))', background: 'rgb(var(--color-border))' }}>
                <th className="text-left px-4 py-2.5 text-xs font-medium uppercase tracking-wide text-muted">Batch</th>
                {isAdmin && <th className="text-left px-4 py-2.5 text-xs font-medium uppercase tracking-wide text-muted">Owner</th>}
                <th className="text-left px-4 py-2.5 text-xs font-medium uppercase tracking-wide text-muted">State</th>
                <th className="text-left px-4 py-2.5 text-xs font-medium uppercase tracking-wide text-muted">Progress</th>
                <th className="text-left px-4 py-2.5 text-xs font-medium uppercase tracking-wide text-muted">Sender</th>
                <th className="text-left px-4 py-2.5 text-xs font-medium uppercase tracking-wide text-muted">Updated</th>
              </tr>
            </thead>
            <tbody>
              {batches.map((b) => (
                <tr key={b.id} style={{ borderTop: '1px solid rgb(var(--color-border))' }} className="hover:bg-bg3">
                  <td className="px-4 py-3">
                    <Link href={`/batches/${b.id}` as Route} className="text-accent hover:underline font-medium">
                      {b.name}
                    </Link>
                  </td>
                  {isAdmin && <td className="px-4 py-3 text-ink whitespace-nowrap">{b.ownerName}</td>}
                  <td className="px-4 py-3"><BatchStateBadge state={b.state} /></td>
                  <td className="px-4 py-3 text-muted whitespace-nowrap">
                    {b.sentCount}/{b.totalRecipients} sent
                    {b.skippedCount > 0 && ` · ${b.skippedCount} skipped`}
                  </td>
                  <td className="px-4 py-3 text-muted whitespace-nowrap">{b.senderName ?? '—'}</td>
                  <td className="px-4 py-3 text-muted whitespace-nowrap">
                    {formatDistanceToNow(new Date(b.updatedAt), { addSuffix: true })}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {pagination && pagination.totalPages > 1 && (
        <div className="mt-4">
          <Pagination page={pagination.page} totalPages={pagination.totalPages}
            total={pagination.total} limit={pagination.limit} onChange={setPage} />
        </div>
      )}
    </DashboardLayout>
  )
}
