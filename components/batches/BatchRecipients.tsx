'use client'

import useSWR from 'swr'
import { Spinner } from '@/components/ui/Spinner'
import { EmptyState } from '@/components/ui/EmptyState'
import { Badge } from '@/components/ui/Badge'
import { listBatchRecipients } from '@/lib/client/batches'
import { STOP_REASON_LABELS, type BatchRecipientState } from '@/lib/workflow/types'

const STATE_TONE: Record<BatchRecipientState, 'success' | 'neutral' | 'warning' | 'danger'> = {
  SENT: 'success',
  PENDING: 'neutral',
  SKIPPED: 'warning',
  FAILED: 'danger',
}

/** Per-recipient outcome, including why anyone was skipped. */
export function BatchRecipients({ batchId }: { batchId: string }) {
  const { data, isLoading } = useSWR(`batch-recipients-${batchId}`, () =>
    listBatchRecipients(batchId, 1, 200),
  )

  if (isLoading) {
    return (
      <div className="flex justify-center py-10" role="status" aria-label="Loading recipients">
        <Spinner />
      </div>
    )
  }

  if (data?.error) {
    return (
      <div role="alert" className="p-4 text-xs text-danger">
        {data.error}
      </div>
    )
  }

  const rows = data?.data?.items ?? []
  if (rows.length === 0) {
    return <EmptyState icon="👤" title="No recipients" description="This batch has no leads." />
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead>
          <tr
            className="text-left"
            style={{
              borderBottom: '1px solid rgba(255,255,255,0.07)',
              background: 'rgba(255,255,255,0.03)',
            }}
          >
            <th className="px-4 py-2.5 text-muted font-medium">Lead</th>
            <th className="px-4 py-2.5 text-muted font-medium">Email</th>
            <th className="px-4 py-2.5 text-muted font-medium">Company</th>
            <th className="px-4 py-2.5 text-muted font-medium">Status</th>
            <th className="px-4 py-2.5 text-muted font-medium">Detail</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} style={{ borderTop: '1px solid rgba(255,255,255,0.04)' }}>
              <td className="px-4 py-2.5 text-[#f0f0f8] whitespace-nowrap">{r.leadName || '—'}</td>
              <td className="px-4 py-2.5 font-mono text-accent">{r.leadEmail}</td>
              <td className="px-4 py-2.5 text-muted whitespace-nowrap">{r.leadCompany || '—'}</td>
              <td className="px-4 py-2.5">
                <Badge variant={STATE_TONE[r.state]} label={r.state} />
              </td>
              <td className="px-4 py-2.5 text-muted">
                {r.stopReason ? STOP_REASON_LABELS[r.stopReason] : r.sentAt ? 'Delivered to provider' : '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
