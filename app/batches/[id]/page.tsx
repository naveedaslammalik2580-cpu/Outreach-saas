'use client'

/**
 * Batch detail: the review wizard while the batch is still editable, and the
 * lifecycle controls plus per-recipient outcomes once it has been approved.
 */
import { useParams } from 'next/navigation'
import useSWR from 'swr'
import { DashboardLayout } from '@/components/layout/DashboardLayout'
import { PageHeader } from '@/components/ui/PageHeader'
import { BackLink } from '@/components/ui/BackLink'
import { Spinner } from '@/components/ui/Spinner'
import { EmptyState } from '@/components/ui/EmptyState'
import { StatCard } from '@/components/ui/StatCard'
import { BatchStateBadge } from '@/components/batches/BatchStateBadge'
import { BatchReviewWizard } from '@/components/batches/BatchReviewWizard'
import { BatchControls } from '@/components/batches/BatchControls'
import { BatchRecipients } from '@/components/batches/BatchRecipients'
import { getBatch } from '@/lib/client/batches'
import { useAuth } from '@/lib/context/auth-context'

const EDITABLE = new Set(['DRAFT', 'READY_FOR_REVIEW'])

export default function BatchDetailPage() {
  const { id } = useParams<{ id: string }>()
  const { user, isAdmin } = useAuth()

  const { data, isLoading, mutate } = useSWR(`batch-${id}`, () => getBatch(id))
  const batch = data?.data
  const error = data?.error ?? null

  if (isLoading) {
    return (
      <DashboardLayout title="Batch">
        <div className="flex justify-center py-20" role="status" aria-label="Loading batch">
          <Spinner />
        </div>
      </DashboardLayout>
    )
  }

  if (error || !batch) {
    return (
      <DashboardLayout title="Batch">
        <EmptyState
          icon="🗂"
          title="Batch not available"
          description={error ?? 'This batch does not exist, or you do not have access to it.'}
        />
      </DashboardLayout>
    )
  }

  const isOwner = batch.ownerId === user?.id
  const canManage = isOwner || isAdmin
  const editable = EDITABLE.has(batch.state)

  return (
    <DashboardLayout title="Batches">
      <BackLink href="/batches" label="Back to batches" />
      <PageHeader
        title={batch.name}
        subtitle={
          isAdmin && !isOwner
            ? `Owned by ${batch.ownerName} · ${batch.totalRecipients} recipients`
            : `${batch.totalRecipients} recipients`
        }
        actions={<BatchStateBadge state={batch.state} />}
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
        <StatCard label="Recipients" value={batch.totalRecipients} />
        <StatCard label="Sent" value={batch.sentCount} accentColor="#10b981" />
        <StatCard label="Skipped" value={batch.skippedCount} accentColor="#f59e0b" />
        <StatCard label="Failed" value={batch.failedCount} accentColor="#ef4444" />
      </div>

      {!canManage && (
        <div
          role="status"
          className="mb-4 px-3 py-2.5 rounded-lg text-xs text-muted"
          style={{ border: '1px solid rgba(255,255,255,0.07)' }}
        >
          You can view this batch but only its owner or an admin can change it.
        </div>
      )}

      {editable && canManage ? (
        <BatchReviewWizard batch={batch} onUpdated={() => void mutate()} />
      ) : (
        <div className="space-y-6">
          {canManage && <BatchControls batch={batch} onUpdated={() => void mutate()} />}

          <div className="rounded-xl border border-[rgba(255,255,255,0.07)] bg-bg2 overflow-hidden">
            <div className="px-4 py-3 border-b border-[rgba(255,255,255,0.07)]">
              <h2 className="text-[13px] font-bold text-[#F2F1FA]">Message</h2>
            </div>
            <div className="p-4 space-y-2">
              <p className="text-[13px] font-semibold text-[#f0f0f8]">
                {batch.subject || <span className="italic text-muted">(no subject)</span>}
              </p>
              <p className="text-[12px] text-muted whitespace-pre-wrap leading-relaxed">
                {batch.body || '(empty body)'}
              </p>
              <p className="text-[11px] text-muted pt-2">
                Sender: {batch.senderName ? `${batch.senderName} (${batch.senderEmail})` : 'none'}
                {batch.scheduledAt &&
                  ` · scheduled for ${new Date(batch.scheduledAt).toLocaleString()}`}
              </p>
            </div>
          </div>

          <div className="rounded-xl border border-[rgba(255,255,255,0.07)] bg-bg2 overflow-hidden">
            <div className="px-4 py-3 border-b border-[rgba(255,255,255,0.07)]">
              <h2 className="text-[13px] font-bold text-[#F2F1FA]">Recipients</h2>
            </div>
            <BatchRecipients batchId={batch.id} />
          </div>
        </div>
      )}
    </DashboardLayout>
  )
}
