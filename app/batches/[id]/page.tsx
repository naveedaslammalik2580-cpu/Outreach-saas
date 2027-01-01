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
import { formatInZone } from '@/lib/time/zoned'
import { getBatch } from '@/lib/client/batches'
import { useAuth } from '@/lib/context/auth-context'

const EDITABLE = new Set(['DRAFT', 'READY_FOR_REVIEW'])

export default function BatchDetailPage() {
  const { id } = useParams<{ id: string }>()
  const { user, isAdmin } = useAuth()

  const { data, isLoading, mutate } = useSWR(`batch-${id}`, () => getBatch(id), { refreshInterval: 30000 })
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
          icon="outreach"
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
      <div className="flex flex-wrap items-center justify-between gap-x-4">
      <BackLink href="/outreach?tab=batches" label="Back to batches" />
      <PageHeader
        title={batch.name}
        actions={<>
          {isAdmin && !isOwner && <span className="break-all text-sm text-muted">Owner · {batch.ownerName}</span>}
          <BatchStateBadge state={batch.state} />
        </>}
      />
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
        <StatCard label="Recipients" value={batch.totalRecipients} />
        <StatCard label="Leads emailed" value={batch.sentCount} accentColor="rgb(var(--color-success))" />
        <StatCard label="Skipped" value={batch.skippedCount} accentColor="rgb(var(--color-warning))" />
        <StatCard label="Failed" value={batch.failedCount} accentColor="rgb(var(--color-danger))" />
      </div>

      {!canManage && (
        <div
          role="status"
          className="mb-4 px-3 py-2.5 rounded-lg text-xs text-muted"
          style={{ border: '1px solid rgb(var(--color-border))' }}
        >
          You can view this batch but only its owner or an admin can change it.
        </div>
      )}

      {editable && canManage ? (
        <BatchReviewWizard batch={batch} onUpdated={() => void mutate()} />
      ) : (
        <div className="space-y-6">
          {canManage && <BatchControls batch={batch} onUpdated={() => void mutate()} />}

          <section className="rounded-2xl border border-border bg-bg2 shadow-sm overflow-hidden">
            <div className="p-5 border-b border-border">
              <h2 className="text-lg font-semibold text-ink tracking-tight">Email sequence</h2>
              <p className="text-sm text-muted mt-1 break-words">
                {batch.senderEmail || 'No mailbox selected'}
                {batch.scheduledAt && ' / Starts ' + formatInZone(new Date(batch.scheduledAt), batch.timezone ?? 'UTC') + ' (' + (batch.timezone ?? 'UTC') + ')'}
              </p>
            </div>
            {batch.steps.map((step, i) => (
              <details key={step.stepNumber} open={i === 0} className="group border-b last:border-b-0 border-border">
                <summary className="cursor-pointer p-5 text-sm font-semibold text-ink hover:bg-bg">
                  <span className="ml-2 mr-3 text-accent">{i === 0 ? 'First email' : 'Follow-up ' + i}</span>
                  {step.subject}
                  {i > 0 && <span className="ml-2 text-muted font-normal">After {step.delayDays} {step.delayDays === 1 ? 'day' : 'days'}</span>}
                </summary>
                <p className="text-sm text-muted whitespace-pre-wrap leading-relaxed px-6 pb-6 break-words">{step.body}</p>
              </details>
            ))}
          </section>

          <div className="rounded-xl border border-border bg-bg2 overflow-hidden">
            <div className="px-4 py-3 border-b border-border">
              <h2 className="text-lg font-semibold text-ink">Recipients</h2>
            </div>
            <BatchRecipients batchId={batch.id} />
          </div>
        </div>
      )}
    </DashboardLayout>
  )
}
