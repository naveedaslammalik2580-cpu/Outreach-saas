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
import { getMembers } from '@/lib/client/workspace'
import { useAuth } from '@/lib/context/auth-context'
import { BATCH_STATES } from '@/lib/workflow/types'

const SELECT_STYLE: React.CSSProperties = {
  background: '#18181f',
  border: '1px solid rgba(255,255,255,0.1)',
  color: '#f0f0f8',
  borderRadius: '0.5rem',
  padding: '0.4rem 0.6rem',
  fontSize: '12px',
  outline: 'none',
  cursor: 'pointer',
}

export default function BatchesPage() {
  const { isAdmin } = useAuth()
  const [page, setPage] = useState(1)
  const [state, setState] = useState('')
  const [userId, setUserId] = useState('')

  const { data, isLoading } = useSWR(['batches', page, state, userId], () =>
    listBatches({ page, limit: 20, state: state || undefined, userId: userId || undefined }),
  )
  const { data: membersRes } = useSWR(isAdmin ? 'batch-members' : null, getMembers)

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
        <div className="rounded-xl border border-[rgba(255,255,255,0.07)] bg-bg2 overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left" style={{ borderBottom: '1px solid rgba(255,255,255,0.07)', background: 'rgba(255,255,255,0.03)' }}>
                <th className="px-4 py-2.5 text-muted font-medium">Batch</th>
                {isAdmin && <th className="px-4 py-2.5 text-muted font-medium">Owner</th>}
                <th className="px-4 py-2.5 text-muted font-medium">State</th>
                <th className="px-4 py-2.5 text-muted font-medium">Progress</th>
                <th className="px-4 py-2.5 text-muted font-medium">Sender</th>
                <th className="px-4 py-2.5 text-muted font-medium">Updated</th>
              </tr>
            </thead>
            <tbody>
              {batches.map((b) => (
                <tr key={b.id} style={{ borderTop: '1px solid rgba(255,255,255,0.04)' }} className="hover:bg-[rgba(255,255,255,0.02)]">
                  <td className="px-4 py-3">
                    <Link href={`/batches/${b.id}` as Route} className="text-accent hover:underline font-medium">
                      {b.name}
                    </Link>
                  </td>
                  {isAdmin && <td className="px-4 py-3 text-[#f0f0f8] whitespace-nowrap">{b.ownerName}</td>}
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
