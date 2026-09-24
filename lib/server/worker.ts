/**
 * The sending worker.
 *
 * Implemented but never started in this phase: nothing here registers a timer,
 * a cron entry or a background loop. `runSendWorker` is an ordinary function
 * that a Phase 6 process (or the existing job runner, once enabled) calls.
 *
 * Concurrency safety comes from the database, not from process memory:
 *
 *   - claiming is a **conditional update** guarded by state and lease expiry,
 *     so two workers cannot hold the same item;
 *   - a lease expires, so an item is recovered if a worker dies mid-flight;
 *   - `idempotencyKey` is unique on both the work item and the email log, so a
 *     recovered item cannot produce a second message.
 *
 * `p-limit` and in-process counters are deliberately not used for correctness —
 * they cannot coordinate across machines.
 */
import { BatchState, RecipientStepState, SendOutcome, WorkItemState } from '@prisma/client'
import { prisma } from '@/lib/db/client'
import { SENDER_DAILY_SUCCESS_THRESHOLD } from '@/lib/workflow/constants'
import { dispatchOutreach } from './dispatch'
import { checkLeadSendable, checkSenderEligibility } from './senderPolicy'
import { batchNeedsReapproval, enqueueDueWork, loadBatch, recordStepSent, settleBatchCompletion } from './batches'
import { createActivity } from '@/lib/db/activity'
import { notifyOwnerAndAdmins, notifyUser } from './notifications'
import { classifyFailure } from './retryPolicy'
import {
  BACKGROUND_JOBS_DISABLED_MESSAGE,
  isBackgroundJobsEnabled,
} from '@/lib/safety/controls'

/** How long a claim is valid before another worker may take over. */
export const LEASE_MS = 2 * 60 * 1000

export interface WorkerResult {
  claimed: number
  sent: number
  failed: number
  skipped: number
  uncertain: number
  message?: string
}

/**
 * Claims one work item for this worker, or returns null.
 *
 * The `updateMany` filter is the lock: it matches only rows that are still
 * claimable, so a second worker racing for the same row updates zero rows and
 * moves on.
 */
async function claimOne(
  workerId: string,
  now: Date,
  scope: { batchId?: string; excludeIds?: string[] } = {},
): Promise<string | null> {
  const candidate = await prisma.sendWorkItem.findFirst({
    where: {
      state: { in: [WorkItemState.PENDING, WorkItemState.CLAIMED] },
      runAfter: { lte: now },
      ...(scope.batchId ? { batchId: scope.batchId } : {}),
      ...(scope.excludeIds?.length ? { id: { notIn: scope.excludeIds } } : {}),
      OR: [{ state: WorkItemState.PENDING }, { leaseExpiresAt: { lt: now } }],
    },
    orderBy: { runAfter: 'asc' },
    select: { id: true, state: true, leaseExpiresAt: true },
  })
  if (!candidate) return null

  const claim = await prisma.sendWorkItem.updateMany({
    where: {
      id: candidate.id,
      // Re-assert the claimable condition; this is what makes it atomic.
      OR: [{ state: WorkItemState.PENDING }, { leaseExpiresAt: { lt: now } }],
    },
    data: {
      state: WorkItemState.CLAIMED,
      claimedBy: workerId,
      claimedAt: now,
      leaseExpiresAt: new Date(now.getTime() + LEASE_MS),
    },
  })

  return claim.count === 1 ? candidate.id : null
}

/**
 * Processes due work.
 *
 * Refuses to run while background jobs are disabled, so the Phase 0 control
 * governs the worker exactly as it governs the scheduler.
 */
export async function runSendWorker(options: {
  workerId: string
  max?: number
  now?: Date
}): Promise<WorkerResult> {
  const result: WorkerResult = { claimed: 0, sent: 0, failed: 0, skipped: 0, uncertain: 0 }

  if (!isBackgroundJobsEnabled()) {
    return { ...result, message: BACKGROUND_JOBS_DISABLED_MESSAGE }
  }

  const now = options.now ?? new Date()
  const max = options.max ?? 25

  for (let i = 0; i < max; i++) {
    const id = await claimOne(options.workerId, now)
    if (!id) break
    result.claimed += 1
    await processItem(id, result)
  }

  return result
}

export interface SendDueResult {
  sent: number
  failed: number
  /** Stopped (reply, suppression, changed sequence) or deferred (quota, retry backoff). */
  skipped: number
  /** Provider outcome unknown; left for reconciliation, never resent. */
  uncertain: number
  /** Steps in this batch still pending after the run, due now or later. */
  remaining: number
  /** Of `remaining`, how many are already due — non-zero after hitting `max`. */
  dueRemaining: number
}

/** Rounds of enqueue → send in one call, so a 0-day follow-up goes out too. */
const SEND_DUE_ROUNDS = 5

/**
 * Sends a batch's due steps now, at a user's request.
 *
 * The manual counterpart to `runSendWorker`, and deliberately **not** gated on
 * `BACKGROUND_JOBS_ENABLED`: nothing runs in the background — a person pressed
 * a button and waits for the answer. `EMAIL_DELIVERY_ENABLED` still governs it,
 * both in the route and inside `dispatchOutreach`.
 *
 * It reuses the worker's own pipeline rather than a parallel one:
 * `enqueueDueWork` queues exactly the PENDING steps whose `dueAt` has passed
 * (never ahead of an unsent earlier step), and `processItem` re-checks approval,
 * brand, reply, suppression, sender eligibility and quota, sends through
 * `dispatchOutreach`, marks the step SENT with its email log — which also sets
 * the next step's `dueAt` from the send time — or FAILED with the reason.
 *
 * Each item is attempted at most once per call, so a step deferred for quota
 * cannot spin, and `max` bounds the request's duration.
 */
export async function sendDueForBatch(input: {
  batchId: string
  workspaceId: string
  actorId: string
  max?: number
}): Promise<SendDueResult> {
  const result: WorkerResult = { claimed: 0, sent: 0, failed: 0, skipped: 0, uncertain: 0 }
  const max = input.max ?? 50
  const workerId = `manual:${input.actorId}:${Date.now()}`
  const attempted: string[] = []

  for (let round = 0; round < SEND_DUE_ROUNDS && attempted.length < max; round++) {
    const batch = await loadBatch(input.batchId, input.workspaceId)
    if (!batch) break
    await enqueueDueWork(batch)

    const before = attempted.length
    while (attempted.length < max) {
      const id = await claimOne(workerId, new Date(), { batchId: batch.id, excludeIds: attempted })
      if (!id) break
      attempted.push(id)
      result.claimed += 1
      const counts = { ...result }
      await processItem(id, result)
      await logAttempt(id, batch, counts, result, input.actorId)
    }
    // Nothing new was sendable, or a send paused the batch: stop here.
    if (attempted.length === before || result.sent === 0) break
  }

  const batch = await loadBatch(input.batchId, input.workspaceId)
  const pending = (batch?.recipients ?? []).flatMap((r) => r.steps).filter((s) => s.state === RecipientStepState.PENDING)
  const now = Date.now()
  return {
    sent: result.sent,
    failed: result.failed,
    skipped: result.skipped,
    uncertain: result.uncertain,
    remaining: pending.length,
    dueRemaining: pending.filter((s) => s.dueAt && s.dueAt.getTime() <= now).length,
  }
}

/** One activity row per attempt, with its outcome, for the audit trail. */
async function logAttempt(
  itemId: string,
  batch: { id: string; name: string; brandId: string; workspaceId: string },
  before: WorkerResult,
  after: WorkerResult,
  actorId: string,
): Promise<void> {
  const item = await prisma.sendWorkItem.findUnique({
    where: { id: itemId },
    select: { leadId: true, batchStepNumber: true, lastError: true },
  })
  if (!item) return
  const lead = await prisma.lead.findUnique({ where: { id: item.leadId }, select: { email: true } })
  const outcome =
    after.sent > before.sent ? 'SENT'
      : after.failed > before.failed ? 'FAILED'
        : after.uncertain > before.uncertain ? 'UNCERTAIN'
          : 'SKIPPED'
  const target = `step ${item.batchStepNumber ?? '?'} to ${lead?.email ?? 'lead'} (“${batch.name}”)`
  const description =
    outcome === 'SENT' ? `Sent ${target}`
      : outcome === 'UNCERTAIN' ? `Sent ${target}; provider outcome unknown`
        : `${outcome === 'FAILED' ? 'Failed to send' : 'Skipped'} ${target}${item.lastError ? `: ${item.lastError.slice(0, 160)}` : ''}`
  await createActivity({
    action: `SEQUENCE_STEP_${outcome}`,
    description,
    userId: actorId,
    workspaceId: batch.workspaceId,
    brandId: batch.brandId,
    leadId: item.leadId,
  })
}

/**
 * Sends one claimed item.
 *
 * Every precondition is re-checked here rather than trusted from enqueue time:
 * approval, suppression, ownership, sender eligibility, schedule and quota can
 * all have changed while the item sat in the queue.
 */
async function processItem(id: string, result: WorkerResult): Promise<void> {
  const item = await prisma.sendWorkItem.findUnique({ where: { id } })
  if (!item) return

  const finish = (state: WorkItemState, error?: string) =>
    prisma.sendWorkItem.update({
      where: { id },
      data: { state, lastError: error ?? null, claimedBy: null, leaseExpiresAt: null },
    })

  // ── re-check the batch's approval, state and content version ───────────
  if (item.batchId) {
    const batch = await loadBatch(item.batchId, item.workspaceId)
    if (!batch) {
      await finish(WorkItemState.CANCELLED, 'Batch no longer exists')
      result.skipped += 1
      return
    }
    if (batch.state === BatchState.PAUSED_BY_USER || batch.state === BatchState.CANCELLED) {
      await finish(WorkItemState.CANCELLED, `Batch ${batch.state}`)
      result.skipped += 1
      return
    }
    if (batch.approvalVersion !== item.approvalVersion || batchNeedsReapproval(batch)) {
      await finish(WorkItemState.CANCELLED, 'Sequence changed after approval; re-approval required')
      result.skipped += 1
      return
    }
    // The brand is re-checked against the batch, not trusted from the queued
    // row. An item queued before a brand-affecting edit must not go out under
    // an identity nobody approved — `batchNeedsReapproval` already covers a
    // changed snapshot, and this covers the row itself being stale.
    if (batch.brandId !== item.brandId) {
      await finish(WorkItemState.CANCELLED, 'Brand changed after this work was queued')
      result.skipped += 1
      return
    }
    if (batch.scheduledAt && batch.scheduledAt.getTime() > Date.now()) {
      await prisma.sendWorkItem.update({
        where: { id },
        data: {
          state: WorkItemState.PENDING,
          runAfter: batch.scheduledAt,
          claimedBy: null,
          leaseExpiresAt: null,
        },
      })
      result.skipped += 1
      return
    }
    // A reply stops the sequence (`stopSequencesForLead`), but work claimed
    // while that ran could still be in flight. Re-check at send time: a lead who
    // replied after this sequence was approved is never followed up.
    const replied = await prisma.lead.findUnique({ where: { id: item.leadId }, select: { repliedAt: true } })
    if (replied?.repliedAt && batch.approvedAt && replied.repliedAt.getTime() >= batch.approvedAt.getTime()) {
      await finish(WorkItemState.CANCELLED, 'LEAD_REPLIED')
      await markStepStopped(item, 'LEAD_REPLIED')
      result.skipped += 1
      return
    }
  }

  // ── suppression and lead state ─────────────────────────────────────────
  const leadCheck = await checkLeadSendable({
    leadId: item.leadId,
    workspaceId: item.workspaceId,
    brandId: item.brandId,
  })
  if (!leadCheck.ok) {
    await finish(WorkItemState.CANCELLED, leadCheck.reason)
    await markStepStopped(item, leadCheck.reason ?? 'LEAD_INVALID')
    result.skipped += 1
    return
  }

  if (!item.senderAccountId) {
    await finish(WorkItemState.FAILED, 'SENDER_MISSING')
    await markStepStopped(item, 'SENDER_MISSING')
    result.failed += 1
    return
  }

  const workspace = await prisma.workspace.findUnique({
    where: { id: item.workspaceId },
    select: { timezone: true },
  })
  const senderCheck = await checkSenderEligibility({
    senderAccountId: item.senderAccountId,
    ownerId: item.ownerId,
    workspaceId: item.workspaceId,
    brandId: item.brandId,
    timezone: workspace?.timezone ?? 'UTC',
  })

  if (!senderCheck.ok) {
    if (senderCheck.reason === 'SENDER_THRESHOLD_REACHED') {
      // Not a failure: the batch pauses and the item waits for capacity.
      await prisma.sendWorkItem.update({
        where: { id },
        data: { state: WorkItemState.PENDING, claimedBy: null, leaseExpiresAt: null },
      })
      await pauseForThreshold(item, senderCheck.sender?.name ?? 'This sender')
      result.skipped += 1
      return
    }
    await finish(WorkItemState.FAILED, senderCheck.reason)
    await markStepStopped(item, senderCheck.reason ?? 'SENDER_INACTIVE')
    result.failed += 1
    return
  }

  // ── send ───────────────────────────────────────────────────────────────
  const dispatched = await dispatchOutreach({
    workspaceId: item.workspaceId,
    brandId: item.brandId,
    ownerId: item.ownerId,
    leadId: item.leadId,
    senderAccountId: item.senderAccountId,
    subject: item.subject,
    body: item.body,
    source: item.source,
    batchId: item.batchId,
    batchStepNumber: item.batchStepNumber,
    idempotencyKey: item.idempotencyKey,
  })

  if (dispatched.outcome === SendOutcome.UNCERTAIN) {
    // Never retried automatically: the message may already have gone out.
    await prisma.sendWorkItem.update({
      where: { id },
      data: {
        state: WorkItemState.UNCERTAIN,
        lastError: dispatched.error ?? 'Provider outcome unknown',
        emailLogId: dispatched.emailLogId ?? null,
        claimedBy: null,
        leaseExpiresAt: null,
      },
    })
    result.uncertain += 1
    return
  }

  if (dispatched.ok && dispatched.emailLogId) {
    await prisma.sendWorkItem.update({
      where: { id },
      data: {
        state: WorkItemState.SUCCEEDED,
        emailLogId: dispatched.emailLogId,
        claimedBy: null,
        leaseExpiresAt: null,
      },
    })
    if (item.batchId && item.batchStepNumber) {
      const recipient = await prisma.batchRecipient.findFirst({
        where: { batchId: item.batchId, leadId: item.leadId },
        select: { id: true },
      })
      if (recipient) {
        await recordStepSent({
          recipientId: recipient.id,
          stepNumber: item.batchStepNumber,
          emailLogId: dispatched.emailLogId,
          acceptedAt: new Date(),
        })
      }
    }
    result.sent += 1
    return
  }

  // ── classified failure: retry only what is worth retrying ──────────────
  const classification = classifyFailure(dispatched.reason, dispatched.error)
  const attempts = item.attempts + 1

  if (classification.retryable && attempts < item.maxAttempts) {
    await prisma.sendWorkItem.update({
      where: { id },
      data: {
        state: WorkItemState.PENDING,
        attempts,
        lastError: dispatched.error ?? classification.reason,
        runAfter: new Date(Date.now() + classification.backoffMs(attempts)),
        claimedBy: null,
        leaseExpiresAt: null,
      },
    })
    result.skipped += 1
    return
  }

  await prisma.sendWorkItem.update({
    where: { id },
    data: {
      state: WorkItemState.FAILED,
      attempts,
      lastError: dispatched.error ?? classification.reason,
      emailLogId: dispatched.emailLogId ?? null,
      claimedBy: null,
      leaseExpiresAt: null,
    },
  })
  await markStepFailed(item, dispatched.error ?? classification.reason)
  result.failed += 1
}

async function markStepStopped(
  item: { batchId: string | null; batchStepNumber: number | null; leadId: string },
  reason: string,
): Promise<void> {
  if (!item.batchId || !item.batchStepNumber) return
  const recipient = await prisma.batchRecipient.findFirst({
    where: { batchId: item.batchId, leadId: item.leadId },
    select: { id: true },
  })
  if (!recipient) return
  // A lead-level stop ends the remaining sequence, not just this step.
  await prisma.batchRecipientStep.updateMany({
    where: { recipientId: recipient.id, state: RecipientStepState.PENDING },
    data: { state: RecipientStepState.SKIPPED, stopReason: reason },
  })
  await settleBatchCompletion(item.batchId)
}

async function markStepFailed(
  item: { batchId: string | null; batchStepNumber: number | null; leadId: string; workspaceId: string; ownerId: string; brandId: string },
  error: string,
): Promise<void> {
  if (!item.batchId || !item.batchStepNumber) return
  const recipient = await prisma.batchRecipient.findFirst({
    where: { batchId: item.batchId, leadId: item.leadId },
    select: { id: true },
  })
  if (!recipient) return
  await prisma.batchRecipientStep.updateMany({
    where: { recipientId: recipient.id, stepNumber: item.batchStepNumber },
    data: { state: RecipientStepState.FAILED, stopReason: error.slice(0, 200) },
  })

  await notifyOwnerAndAdmins({
    brandId: item.brandId,
    workspaceId: item.workspaceId,
    ownerId: item.ownerId,
    type: 'FOLLOW_UP_FAILED',
    severity: 'CRITICAL',
    title: 'A sequence step failed',
    message: `Step ${item.batchStepNumber} could not be sent: ${error.slice(0, 160)}`,
    href: `/batches/${item.batchId}`,
    dedupeKey: `step-failed:${recipient.id}:${item.batchStepNumber}`,
  })
  await settleBatchCompletion(item.batchId)
}

/**
 * Pauses a batch that has exhausted its sender for the day, once.
 *
 * The dedupe key includes the workspace day, so the owner is told once per day
 * rather than on every polling pass.
 */
async function pauseForThreshold(
  item: { batchId: string | null; workspaceId: string; ownerId: string; senderAccountId: string | null; brandId: string },
  senderName: string,
): Promise<void> {
  if (!item.batchId) return
  const batch = await prisma.outreachBatch.findUnique({
    where: { id: item.batchId },
    select: { id: true, name: true, state: true },
  })
  // A pause the user chose must not be overwritten by a threshold pause.
  if (!batch || batch.state === BatchState.PAUSED_BY_USER || batch.state === BatchState.CANCELLED) {
    return
  }

  await prisma.outreachBatch.update({
    where: { id: item.batchId },
    data: {
      state: BatchState.PAUSED_SENDER_CHANGE_REQUIRED,
      pausedReason: 'SENDER_THRESHOLD_REACHED',
    },
  })

  const day = new Date().toISOString().slice(0, 10)
  await notifyUser({
    brandId: item.brandId,
    workspaceId: item.workspaceId,
    userId: item.ownerId,
    type: 'SENDER_THRESHOLD_REACHED',
    severity: 'WARNING',
    title: 'Daily sender limit reached',
    message: `${senderName} reached ${SENDER_DAILY_SUCCESS_THRESHOLD} successful sends today.`,
    href: '/resources?tab=senders',
    dedupeKey: `threshold:${item.senderAccountId}:${day}`,
  })
  await notifyOwnerAndAdmins({
    brandId: item.brandId,
    workspaceId: item.workspaceId,
    ownerId: item.ownerId,
    type: 'SENDER_CHANGE_REQUIRED',
    severity: 'CRITICAL',
    title: 'Sender change required',
    message:
      `“${batch.name}” paused after ${SENDER_DAILY_SUCCESS_THRESHOLD} successful sends from ${senderName}. ` +
      'Choose another sender assigned to you, or wait for the daily reset.',
    href: `/batches/${batch.id}`,
    dedupeKey: `sender-change:${batch.id}:${day}`,
  })
}
