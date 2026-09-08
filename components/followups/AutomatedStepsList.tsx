'use client'

/**
 * Automatic email steps a sequence will send.
 *
 * Deliberately has no "mark done": nobody completes an email by hand. The
 * available controls act on the batch that owns the step — pause, resume, or
 * open it.
 */
import { useMemo, useState } from 'react'
import useSWR from 'swr'
import Link from 'next/link'
import { format } from 'date-fns'
import type { Route } from 'next'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { FollowUpRowSkeleton } from '@/components/ui/Skeleton'
import { listAutomatedSteps, type AutomatedStep } from '@/lib/client/followups'
import { pauseBatch, resumeBatch } from '@/lib/client/batches'
import { STOP_REASON_LABELS, type StopReason } from '@/lib/workflow/types'
import toast from 'react-hot-toast'

type Filter = 'all' | 'PENDING' | 'SENT' | 'SKIPPED' | 'FAILED'

const FILTERS: Array<{ value: Filter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'PENDING', label: 'Waiting' },
  { value: 'SENT', label: 'Sent' },
  { value: 'SKIPPED', label: 'Stopped' },
  { value: 'FAILED', label: 'Failed' },
]

/** Plain-language status for one step, and the tone to render it in. */
function describe(step: AutomatedStep): { label: string; tone: 'neutral' | 'info' | 'success' | 'warning' | 'danger' } {
  if (step.state === 'SENT') return { label: 'Sent', tone: 'success' }
  if (step.state === 'FAILED') return { label: 'Failed', tone: 'danger' }
  if (step.state === 'SKIPPED') {
    return {
      label: step.stopReason
        ? STOP_REASON_LABELS[step.stopReason as StopReason] ?? 'Stopped'
        : 'Stopped',
      tone: 'warning',
    }
  }
  if (step.batchState === 'PAUSED_BY_USER') return { label: 'Paused by you', tone: 'warning' }
  if (step.batchState === 'PAUSED_SENDER_CHANGE_REQUIRED') {
    return { label: 'Paused — sender change required', tone: 'warning' }
  }
  if (step.batchState === 'READY_FOR_REVIEW' || step.batchState === 'DRAFT') {
    return { label: 'Waiting for approval', tone: 'neutral' }
  }
  if (step.plannedAt) return { label: 'Scheduled', tone: 'info' }
  return { label: 'Waiting for the previous step', tone: 'neutral' }
}

export function AutomatedStepsList() {
  const [filter, setFilter] = useState<Filter>('all')
  const [busyBatch, setBusyBatch] = useState<string | null>(null)

  const { data, isLoading, error, mutate } = useSWR('automated-steps', () =>
    listAutomatedSteps(),
  )

  const steps = useMemo(() => {
    const rows = data?.data?.items ?? []
    return filter === 'all' ? rows : rows.filter((s) => s.state === filter)
  }, [data?.data?.items, filter])

  async function toggleBatch(step: AutomatedStep, action: 'pause' | 'resume') {
    setBusyBatch(step.batchId)
    const { error: err } =
      action === 'pause' ? await pauseBatch(step.batchId) : await resumeBatch(step.batchId)
    setBusyBatch(null)
    if (err) { toast.error(err); return }
    toast.success(action === 'pause' ? 'Sequence paused' : 'Sequence resumed')
    void mutate()
  }

  return (
    <div>
      <p className="text-sm text-muted mb-4">
        Emails your approved sequences send on their own. They are not tasks — there is nothing to
        tick off. Pause the batch to stop them.
      </p>

      <div className="flex gap-2 flex-wrap mb-4" role="group" aria-label="Filter automated emails">
        {FILTERS.map((f) => (
          <button
            key={f.value}
            type="button"
            aria-pressed={filter === f.value}
            onClick={() => setFilter(f.value)}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium min-h-[32px] transition-colors ${
              filter === f.value
                ? 'bg-accent/15 text-accent border border-accent/40'
                : 'text-muted border border-[rgba(255,255,255,0.1)] hover:text-[#f0f0f8]'
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {error && <p className="text-danger text-sm mb-4">Failed to load automated emails.</p>}

      {isLoading ? (
        <div className="flex flex-col gap-2">
          {Array.from({ length: 4 }).map((_, i) => <FollowUpRowSkeleton key={i} />)}
        </div>
      ) : steps.length === 0 ? (
        <EmptyState
          icon="🤖"
          title="No automated emails here"
          description="Approve a batch and its sequence steps will appear, with the time each one is due."
        />
      ) : (
        <ul className="flex flex-col gap-2">
          {steps.map((step) => {
            const status = describe(step)
            const canPause = step.state === 'PENDING' &&
              (step.batchState === 'SCHEDULED' || step.batchState === 'SENDING')
            const canResume = step.state === 'PENDING' && step.batchState === 'PAUSED_BY_USER'

            return (
              <li
                key={step.id}
                className="rounded-xl border border-[rgba(255,255,255,0.08)] bg-[#18181f] p-4"
              >
                <div className="flex flex-col lg:flex-row lg:items-start gap-3">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-[#f0f0f8]">{step.leadName}</span>
                      <Badge variant="neutral" label={`Step ${step.stepNumber} of ${step.totalSteps}`} />
                      <Badge variant={status.tone} label={status.label} />
                    </div>

                    <p className="text-xs text-muted mt-1 truncate">
                      {step.leadCompany} · <span className="font-mono text-accent">{step.leadEmail}</span>
                    </p>

                    <p className="text-sm text-[#c9c9d6] mt-2 truncate">
                      <span className="text-muted">Subject:</span> {step.subject || '— not written yet —'}
                    </p>
                    {step.bodyPreview && (
                      <p className="text-xs text-muted mt-1 line-clamp-2">{step.bodyPreview}</p>
                    )}

                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted mt-2">
                      <span>
                        Sequence:{' '}
                        <Link href={`/batches/${step.batchId}` as Route} className="text-accent hover:underline">
                          {step.batchName}
                        </Link>
                      </span>
                      <span>
                        {step.sentAt
                          ? `Sent ${format(new Date(step.sentAt), 'd MMM yyyy, HH:mm')}`
                          : step.plannedAt
                            ? `Planned ${format(new Date(step.plannedAt), 'd MMM yyyy, HH:mm')} (${step.timezone})`
                            : 'Starts after the previous step is sent'}
                      </span>
                      <span>From: {step.senderName ?? 'No sender assigned'}</span>
                    </div>
                  </div>

                  <div className="flex gap-2 flex-shrink-0">
                    {canPause && (
                      <Button
                        variant="secondary"
                        size="sm"
                        loading={busyBatch === step.batchId}
                        onClick={() => void toggleBatch(step, 'pause')}
                      >
                        Pause sequence
                      </Button>
                    )}
                    {canResume && (
                      <Button
                        variant="secondary"
                        size="sm"
                        loading={busyBatch === step.batchId}
                        onClick={() => void toggleBatch(step, 'resume')}
                      >
                        Resume
                      </Button>
                    )}
                    <Link href={`/batches/${step.batchId}` as Route}>
                      <Button variant="ghost" size="sm">View batch</Button>
                    </Link>
                  </div>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
