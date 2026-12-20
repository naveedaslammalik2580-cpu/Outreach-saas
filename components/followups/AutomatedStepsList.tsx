'use client'

/**
 * Automatic email steps a sequence will send.
 *
 * Deliberately has no "mark done": nobody completes an email by hand. The
 * available controls act on the batch that owns the step — pause, resume, or
 * open it — plus "Send all due follow-ups", which sends every due step now.
 */
import { useMemo, useState } from 'react'
import useSWR from 'swr'
import Link from 'next/link'
import type { Route } from 'next'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { FollowUpRowSkeleton } from '@/components/ui/Skeleton'
import { listAutomatedSteps, type AutomatedStep } from '@/lib/client/followups'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { describeSendDue, pauseBatch, resumeBatch, sendDueSteps, type SendDueResult } from '@/lib/client/batches'
import { STOP_REASON_LABELS, type StopReason } from '@/lib/workflow/types'
import toast from 'react-hot-toast'
import { formatInZone, isValidTimeZone, zoneLabel } from '@/lib/time/zoned'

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
  if (step.plannedAt && new Date(step.plannedAt).getTime() <= Date.now()) return { label: 'Due now', tone: 'info' }
  if (step.plannedAt) return { label: 'Waiting', tone: 'warning' }
  return { label: 'Waiting for the previous step', tone: 'neutral' }
}

export function AutomatedStepsList() {
  const [filter, setFilter] = useState<Filter>('all')
  const [search, setSearch] = useState('')
  const [busyBatch, setBusyBatch] = useState<string | null>(null)

  const { data, isLoading, error, mutate } = useSWR('automated-steps', () =>
    listAutomatedSteps(),
  )

  const steps = useMemo(() => {
    const rows = data?.data?.items ?? []
    const q = search.trim().toLowerCase()
    return rows.filter((s) =>
      (filter === 'all' || s.state === filter) &&
      (!q || [s.leadName, s.leadEmail, s.leadCompany, s.batchName].some((v) => v?.toLowerCase().includes(q))),
    )
  }, [data?.data?.items, filter, search])

  // Batches that can send right now, with how many steps each has due.
  const dueByBatch = useMemo(() => {
    const now = Date.now()
    const counts = new Map<string, number>()
    for (const s of data?.data?.items ?? []) {
      if (s.state !== 'PENDING' || !s.plannedAt || new Date(s.plannedAt).getTime() > now) continue
      if (s.batchState !== 'SCHEDULED' && s.batchState !== 'SENDING') continue
      counts.set(s.batchId, (counts.get(s.batchId) ?? 0) + 1)
    }
    return counts
  }, [data?.data?.items])
  const dueTotal = [...dueByBatch.values()].reduce((a, b) => a + b, 0)
  const [confirmSend, setConfirmSend] = useState(false)
  const [sending, setSending] = useState(false)

  // One batch at a time, so each keeps its own checks and a failure in one
  // does not stop the others.
  async function sendAllDue() {
    setSending(true)
    const total: SendDueResult = { sent: 0, failed: 0, skipped: 0, uncertain: 0, remaining: 0, dueRemaining: 0 }
    const errors: string[] = []
    for (const batchId of dueByBatch.keys()) {
      const { data: r, error: err } = await sendDueSteps(batchId)
      if (err || !r) { errors.push(err ?? 'Sending failed'); continue }
      total.sent += r.sent
      total.failed += r.failed
      total.skipped += r.skipped
      total.uncertain += r.uncertain
      total.remaining += r.remaining
      total.dueRemaining += r.dueRemaining
    }
    setSending(false)
    if (errors.length) toast.error([...new Set(errors)].join(' · '))
    if (errors.length < dueByBatch.size) {
      ;(total.failed > 0 ? toast.error : toast.success)(describeSendDue(total))
    }
    void mutate()
  }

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
      {dueTotal > 0 && (
        <div className="flex items-center justify-between gap-3 flex-wrap mb-4 rounded-lg border border-border px-3 py-2.5">
          <p className="text-sm text-ink">
            {dueTotal} follow-up{dueTotal === 1 ? ' is' : 's are'} due across {dueByBatch.size} batch{dueByBatch.size === 1 ? '' : 'es'}.
          </p>
          <Button onClick={() => setConfirmSend(true)} loading={sending}>
            Send all due follow-ups
          </Button>
        </div>
      )}
      <ConfirmDialog
        isOpen={confirmSend}
        onClose={() => setConfirmSend(false)}
        onConfirm={() => {
          setConfirmSend(false)
          void sendAllDue()
        }}
        title="Send due follow-ups?"
        message={`Send ${dueTotal} due follow-up${dueTotal === 1 ? '' : 's'} now?`}
        confirmLabel="Send now"
      />

      <div className="flex gap-2 flex-wrap items-center mb-4" role="group" aria-label="Filter automated emails">
        {FILTERS.map((f) => (
          <button
            key={f.value}
            type="button"
            aria-pressed={filter === f.value}
            onClick={() => setFilter(f.value)}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium min-h-[32px] transition-colors ${
              filter === f.value
                ? 'bg-accent/15 text-accent border border-accent/40'
                : 'text-muted border border-border hover:text-ink'
            }`}
          >
            {f.label}
          </button>
        ))}
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search lead..."
          aria-label="Search follow-ups"
          className="ml-auto w-full sm:w-56 px-3 py-1.5 rounded-lg text-sm bg-bg2 border border-border text-ink placeholder-muted outline-none focus:border-accent"
        />
      </div>

      {error && <p className="text-danger text-sm mb-4">Failed to load automated emails.</p>}

      {isLoading ? (
        <div className="flex flex-col gap-2">
          {Array.from({ length: 4 }).map((_, i) => <FollowUpRowSkeleton key={i} />)}
        </div>
      ) : steps.length === 0 ? (
        <div className="rounded-xl border border-border bg-bg2 px-4 py-6 text-center">
          <p className="text-sm font-semibold text-ink">No follow-up emails here</p>
        </div>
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
                className="rounded-xl border border-border bg-bg2 px-4 py-3"
              >
                <div className="flex flex-col lg:flex-row lg:items-start gap-3">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-ink">{step.leadName} — Step {step.stepNumber} of {step.totalSteps}</span>
                      <span className="ml-auto"><Badge variant={status.tone} label={status.label} /></span>
                    </div>

                    <p className="text-xs text-muted mt-1 truncate">
                      <span className="font-mono">{step.leadEmail}</span>{step.leadCompany ? ` · ${step.leadCompany}` : ''}
                    </p>

                    <p className="text-sm text-ink mt-2 truncate">
                      <span className="text-muted">Subject:</span> {step.subject || '— not written yet —'}
                    </p>
                    {step.bodyPreview && (
                      <p className="text-xs text-muted mt-1 line-clamp-2">{step.bodyPreview}</p>
                    )}

                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted mt-2">
                      <span>
                        Sequence:{' '}
                        <Link href={`/batches/${step.batchId}` as Route} className="text-accent hover:underline">
                          {step.batchName}
                        </Link>
                      </span>
                      <span>
                        {step.sentAt
                          ? `Sent ${formatInZone(new Date(step.sentAt), isValidTimeZone(step.timezone) ? step.timezone : 'UTC')} (${zoneLabel(isValidTimeZone(step.timezone) ? step.timezone : 'UTC')})`
                          : step.plannedAt
                            ? `Planned ${formatInZone(new Date(step.plannedAt), isValidTimeZone(step.timezone) ? step.timezone : 'UTC')} (${zoneLabel(isValidTimeZone(step.timezone) ? step.timezone : 'UTC')})`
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
