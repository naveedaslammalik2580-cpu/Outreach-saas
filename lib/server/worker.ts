/**
 * The sending worker.
 *
 * Started by the jobs scheduler (`lib/jobs/sequence-worker.ts`, every five
 * minutes) whenever `BACKGROUND_JOBS_ENABLED` is on; the manual "send due"
 * button remains as the on-demand path and is not gated on that flag.
 *
 * Concurrency safety comes from the database, not from process memory:
 *
 *   - claiming is a **conditional update** guarded by state and lease expiry,
 *     so two workers cannot hold the same item;
 *   - a lease expires, so an item is recovered if a worker dies mid-flight;
 *   - finishing is also conditional on still holding the claim, so a worker
 *     whose lease lapsed mid-send cannot overwrite the item another worker
 *     has since reclaimed;
 *   - `idempotencyKey` is unique on both the work item and the email log, so a
 *     recovered item cannot produce a second message.
 *
 * `p-limit` and in-process counters are deliberately not used for correctness —
 * they cannot coordinate across machines.
 */
import { BatchState, RecipientStepState, SendOutcome, WorkItemState } from '@prisma/client'
import { prisma } from '@/lib/db/client'
import { dispatchOutreach } from './dispatch'
import { checkLeadSendable, checkSenderEligibility } from './senderPolicy'
import { batchNeedsReapproval, enqueueDueWork, loadBatch, recordStepSent, settleBatchCompletion } from './batches'
import { createActivity } from '@/lib/db/activity'
import { notifyOwnerAndAdmins, notifyUser } from './notifications'
import { classifyFailure } from './retryPolicy'
import { nextWorkspaceMidnight } from './quota'
import { captureServerError } from '@/lib/observability/capture'
import {
  BACKGROUND_JOBS_DISABLED_MESSAGE,
  isBackgroundJobsEnabled,
} from '@/lib/safety/controls'

/** How long a claim is valid before another worker may take over. */
export const LEASE_MS = 2 * 60 * 1000

/** Rounds of enqueue → send in one call, so a 0-day follow-up goes out too. */
const SEND_DUE_ROUNDS = 5

export interface WorkerResult {
  claimed: number
  sent: number
  failed: number
  skipped: number
  uncertain: number
  /** Items this worker lost to lease expiry/reclaim before it could finish. */
  stale: number
  message?: string
}

const emptyResult = (): WorkerResult => ({
  claimed: 0,
  sent: 0,
  failed: 0,
  skipped: 0,
  uncertain: 0,
  stale: 0,
})

/**
 * A claim token unique to one run.
 *
 * Conditional finishing compares `claimedBy`, so the token must never repeat
 * across runs: a stale worker from an earlier run must not match a fresh
 * claim that happens to carry the same worker name.
 */
function mintWorkerId(prefix: string): string {
  const unique =
    globalThis.crypto?.randomUUID?.() ??
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  return `${prefix}:${unique}`
}

/**
 * Extends a claim this worker still holds. Returns false when the item has
 * been reclaimed or finished by someone else — the caller must then stop
 * without sending or writing any outcome.
 */
export async function renewWorkItemLease(id: string, workerId: string): Promise<boolean> {
  const renewed = await prisma.sendWorkItem.updateMany({
    where: { id, claimedBy: workerId, state: WorkItemState.CLAIMED },
    data: { leaseExpiresAt: new Date(Date.now() + LEASE_MS) },
  })
  return renewed.count === 1
}

/**
 * Writes an outcome only if this worker still holds the claim.
 *
 * This is the fence against the lease-expiry race: if processing outlived
 * the lease and another worker reclaimed (or already finished) the item,
 * this update matches zero rows and the newer owner's state stands.
 */
/** The outcome fields a finishing worker may write. */
export interface WorkItemOutcome {
  state: WorkItemState
  lastError?: string | null
  emailLogId?: string | null
  attempts?: number
  runAfter?: Date
  claimedBy?: string | null
  leaseExpiresAt?: Date | null
}

export async function finishClaimedWorkItem(
  id: string,
  workerId: string,
  data: WorkItemOutcome,
): Promise<boolean> {
  const updated = await prisma.sendWorkItem.updateMany({
    where: { id, claimedBy: workerId, state: WorkItemState.CLAIMED },
    data,
  })
  return updated.count === 1
}

/**
 * #33: an unexpected exception releases the claim immediately instead of
 * leaving the item CLAIMED until lease expiry. Bounded by maxAttempts:
 * exhausted items finish FAILED (terminal) rather than looping forever.
 * Conditional on still holding the claim, like every other finish.
 */
async function releaseAfterException(id: string, workerId: string, error: unknown): Promise<void> {
  const message = error instanceof Error ? error.message : 'Unexpected worker error'
  try {
    const item = await prisma.sendWorkItem.findUnique({
      where: { id },
      select: {
        attempts: true, maxAttempts: true, idempotencyKey: true,
        batchId: true, batchStepNumber: true, leadId: true,
        workspaceId: true, ownerId: true, brandId: true,
      },
    })
    // An exception after the provider may have accepted must never become a
    // fresh attempt with a new idempotency key — that is a duplicate send.
    // The attempt's EmailLog claim is the evidence: ACCEPTED/UNCERTAIN logs
    // settle the item without resending; only a proven FAILED log (or no
    // log, meaning dispatch never claimed) may retry.
    if (item) {
      const attemptLog = await prisma.emailLog.findUnique({
        where: { idempotencyKey: `${item.idempotencyKey}:attempt:${item.attempts}` },
        select: { id: true, outcome: true },
      })
      if (attemptLog && attemptLog.outcome !== SendOutcome.FAILED) {
        const uncertain = attemptLog.outcome === SendOutcome.UNCERTAIN
        const held = await finishClaimedWorkItem(id, workerId, {
          state: uncertain ? WorkItemState.UNCERTAIN : WorkItemState.SUCCEEDED,
          emailLogId: attemptLog.id,
          lastError: uncertain ? `UNCERTAIN: ${message.slice(0, 400)}` : null,
          claimedBy: null,
          leaseExpiresAt: null,
        })
        if (held && item.batchId && item.batchStepNumber) {
          const recipient = await prisma.batchRecipient.findFirst({
            where: { batchId: item.batchId, leadId: item.leadId },
            select: { id: true },
          })
          if (recipient) {
            if (uncertain) {
              await markStepFailed(item, `UNCERTAIN: ${message}`)
            } else {
              await recordStepSent({
                recipientId: recipient.id,
                stepNumber: item.batchStepNumber,
                emailLogId: attemptLog.id,
                acceptedAt: new Date(),
              })
            }
          }
        }
        return
      }
    }
    const attempts = (item?.attempts ?? 0) + 1
    const exhausted = !item || attempts >= item.maxAttempts
    await finishClaimedWorkItem(id, workerId, {
      state: exhausted ? WorkItemState.FAILED : WorkItemState.PENDING,
      attempts,
      lastError: message.slice(0, 500),
      runAfter: new Date(Date.now() + Math.min(60, 2 ** attempts) * 60_000),
      claimedBy: null,
      leaseExpiresAt: null,
    })
  } catch (releaseError) {
    // Lease expiry remains the backstop recovery path.
    captureServerError(releaseError, { area: 'worker:release', job: 'sequence-worker' })
  }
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
  // Losing a claim race must not abandon the whole pass, and a stale
  // candidate must never be claimed after another worker deferred it:
  // the claim update re-asserts runAfter as well as state/lease.
  const tried: string[] = [...(scope.excludeIds ?? [])]
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = await prisma.sendWorkItem.findFirst({
      where: {
        state: { in: [WorkItemState.PENDING, WorkItemState.CLAIMED] },
        runAfter: { lte: now },
        ...(scope.batchId ? { batchId: scope.batchId } : {}),
        ...(tried.length ? { id: { notIn: tried } } : {}),
        OR: [{ state: WorkItemState.PENDING }, { leaseExpiresAt: { lt: now } }],
      },
      orderBy: { runAfter: 'asc' },
      select: { id: true, state: true, leaseExpiresAt: true },
    })
    if (!candidate) return null
    tried.push(candidate.id)

    const claim = await prisma.sendWorkItem.updateMany({
      where: {
        id: candidate.id,
        runAfter: { lte: now },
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
    if (claim.count === 1) return candidate.id
  }
  return null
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
  const result = emptyResult()

  if (!isBackgroundJobsEnabled()) {
    return { ...result, message: BACKGROUND_JOBS_DISABLED_MESSAGE }
  }

  await claimAndProcess(mintWorkerId(options.workerId), options.max ?? 25, result, options.now)
  return result
}

/** Claims and processes due items until none are left or `max` is reached. */
async function claimAndProcess(
  workerId: string,
  max: number,
  result: WorkerResult,
  _now: Date = new Date(),
): Promise<void> {
  // Fresh time per claim: a long pass must not claim against a stale clock.
  while (result.claimed < max) {
    const id = await claimOne(workerId, new Date())
    if (!id) break
    result.claimed += 1
    // #33: one bad item must not abort the loop or stay CLAIMED until lease
    // expiry. Release it for a bounded retry and keep processing due work.
    try {
      await processItem(id, workerId, result)
    } catch (error) {
      captureServerError(error, { area: 'worker:item', job: 'sequence-worker' })
      await releaseAfterException(id, workerId, error)
      result.failed += 1
    }
  }
}

export interface SequenceWorkerResult extends WorkerResult {
  /** Work items newly queued from due sequence steps during this run. */
  enqueued: number
}

/** Batches whose due steps are queued per tick; the next tick takes the rest. */
const SEQUENCE_ENQUEUE_BATCH_LIMIT = 50

/**
 * Queues work items for every sequence step that has come due.
 *
 * Approving a batch only queues the steps due at that moment, and a
 * follow-up's due time is set when the previous step sends — so without
 * this sweep a scheduled worker would never see follow-ups at all.
 * `enqueueDueWork` re-checks batch state, approval version and step order
 * per batch, and its idempotency keys make re-queueing a no-op.
 */
export async function enqueueDueSequenceWork(now: Date = new Date()): Promise<number> {
  // Active batches first: scanning due steps globally let paused/cancelled
  // batches' steps fill the window and starve batches that may actually send.
  const batches = await prisma.outreachBatch.findMany({
    where: { state: { in: [BatchState.SCHEDULED, BatchState.SENDING] } },
    orderBy: { scheduledAt: 'asc' },
    take: SEQUENCE_ENQUEUE_BATCH_LIMIT,
    select: { id: true, workspaceId: true },
  })

  let enqueued = 0
  for (const ref of batches) {
    const batch = await loadBatch(ref.id, ref.workspaceId)
    if (batch) enqueued += await enqueueDueWork(batch, now)
  }
  return enqueued
}

/**
 * One scheduled sequence pass: queue newly due steps, then send due work.
 *
 * Rounds repeat enqueue → send so a 0-day follow-up made due by a send in
 * this same pass goes out now rather than on the next tick. Refuses to run
 * while background jobs are disabled, exactly like `runSendWorker`.
 */
export async function runSequenceWorker(options: {
  workerId: string
  max?: number
}): Promise<SequenceWorkerResult> {
  const result: SequenceWorkerResult = { ...emptyResult(), enqueued: 0 }

  if (!isBackgroundJobsEnabled()) {
    return { ...result, message: BACKGROUND_JOBS_DISABLED_MESSAGE }
  }

  const workerId = mintWorkerId(options.workerId)
  const max = options.max ?? 25

  for (let round = 0; round < SEND_DUE_ROUNDS && result.claimed < max; round++) {
    result.enqueued += await enqueueDueSequenceWork()
    const before = result.claimed
    await claimAndProcess(workerId, max, result)
    // Nothing was claimable (or everything due is deferred): stop here.
    if (result.claimed === before) break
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
  const result = emptyResult()
  const max = input.max ?? 50
  const workerId = mintWorkerId(`manual:${input.actorId}`)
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
      try {
        await processItem(id, workerId, result)
      } catch (error) {
        captureServerError(error, { area: 'worker:item', job: 'sequence-worker' })
        await releaseAfterException(id, workerId, error)
        result.failed += 1
      }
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
 *
 * The lease is renewed while processing runs, and every outcome write is
 * conditional on still holding the claim (`finishClaimedWorkItem`). If the
 * lease lapsed anyway and another worker reclaimed the item, this worker
 * writes nothing, counts the item stale, and leaves step state to the new
 * owner — it cannot overwrite a reclaimed item or double-mark a step.
 */
async function processItem(id: string, workerId: string, result: WorkerResult): Promise<void> {
  const item = await prisma.sendWorkItem.findUnique({ where: { id } })
  if (!item) return
  if (item.claimedBy !== workerId || item.state !== WorkItemState.CLAIMED) {
    // Reclaimed (or finished) between claiming and loading.
    result.stale += 1
    return
  }

  // Keep the lease alive through slow checks and the provider call, so a
  // long send is not reclaimed underneath us. Renewal failure is not acted
  // on here: the pre-send fence and conditional finish below are the guards.
  const renewTimer = setInterval(() => {
    void renewWorkItemLease(id, workerId).catch(() => undefined)
  }, Math.floor(LEASE_MS / 3))
  renewTimer.unref?.()

  try {
    await processClaimedItem(item, workerId, result)
  } finally {
    clearInterval(renewTimer)
  }
}

type ClaimedItem = NonNullable<Awaited<ReturnType<typeof prisma.sendWorkItem.findUnique>>>

async function processClaimedItem(
  item: ClaimedItem,
  workerId: string,
  result: WorkerResult,
): Promise<void> {
  const id = item.id

  /**
   * Conditional outcome write. False means the claim was lost: count the
   * item stale once and let the caller skip its side effects (step marks,
   * notifications, counters) — the new owner performs them.
   */
  const transition = async (data: WorkItemOutcome): Promise<boolean> => {
    const held = await finishClaimedWorkItem(id, workerId, data)
    if (!held) {
      console.warn(`[worker] Lost claim on work item ${id}; leaving it to its new owner`)
      result.stale += 1
    }
    return held
  }

  const finish = (state: WorkItemState, error?: string) =>
    transition({ state, lastError: error ?? null, claimedBy: null, leaseExpiresAt: null })
  if (item.source === 'CAMPAIGN') {
    if (await finish(WorkItemState.CANCELLED, 'CAMPAIGN_RETIRED')) result.skipped += 1
    return
  }

  // Re-check batch approval, state and content version.
  if (item.batchId) {
    const batch = await loadBatch(item.batchId, item.workspaceId)
    if (!batch) {
      if (await finish(WorkItemState.CANCELLED, 'Batch no longer exists')) result.skipped += 1
      return
    }
    if (batch.state !== BatchState.SCHEDULED && batch.state !== BatchState.SENDING) {
      // Paused (by user or for sender change), draft, approved-not-started,
      // completed or cancelled: nothing sends. The item is cancelled rather
      // than deferred so it cannot be reclaimed every tick; resume/re-approval
      // re-queues it (enqueueDueWork reactivates cancelled items for steps
      // that are still pending), and the step itself stays PENDING while paused.
      if (await finish(WorkItemState.CANCELLED, `Batch ${batch.state}`)) result.skipped += 1
      return
    }
    if (batch.approvalVersion !== item.approvalVersion || batchNeedsReapproval(batch)) {
      if (
        await finish(
          WorkItemState.CANCELLED,
          'Sequence changed after approval; re-approval required',
        )
      ) {
        result.skipped += 1
      }
      return
    }
    // The brand is re-checked against the batch, not trusted from the queued
    // row. An item queued before a brand-affecting edit must not go out under
    // an identity nobody approved — `batchNeedsReapproval` already covers a
    // changed snapshot, and this covers the row itself being stale.
    if (batch.brandId !== item.brandId) {
      if (await finish(WorkItemState.CANCELLED, 'Brand changed after this work was queued')) {
        result.skipped += 1
      }
      return
    }
    if (batch.scheduledAt && batch.scheduledAt.getTime() > Date.now()) {
      const deferred = await transition({
        state: WorkItemState.PENDING,
        runAfter: batch.scheduledAt,
        claimedBy: null,
        leaseExpiresAt: null,
      })
      if (deferred) result.skipped += 1
      return
    }
    // A reply stops the sequence (`stopSequencesForLead`), but work claimed
    // while that ran could still be in flight. Re-check at send time: a lead who
    // replied after this sequence was approved is never followed up.
    const replied = await prisma.lead.findUnique({ where: { id: item.leadId }, select: { repliedAt: true } })
    // #37: any recorded reply stops follow-up, even one that arrived before
    // this batch was approved (approving over a replied lead must not mail them).
    if (replied?.repliedAt) {
      if (await finish(WorkItemState.CANCELLED, 'LEAD_REPLIED')) {
        await markStepStopped(item, 'LEAD_REPLIED')
        result.skipped += 1
      }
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
    if (await finish(WorkItemState.CANCELLED, leadCheck.reason)) {
      await markStepStopped(item, leadCheck.reason ?? 'LEAD_INVALID')
      result.skipped += 1
    }
    return
  }

  if (!item.senderAccountId) {
    if (await finish(WorkItemState.FAILED, 'SENDER_MISSING')) {
      await markStepStopped(item, 'SENDER_MISSING')
      result.failed += 1
    }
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
    if (senderCheck.reason === 'GMAIL_DISCONNECTED') {
      // Keep the approved step pending until the owner reconnects.
      if (await transition({
        state: WorkItemState.PENDING, claimedBy: null, leaseExpiresAt: null,
        lastError: senderCheck.reason, runAfter: new Date(Date.now() + 15 * 60_000),
      })) result.skipped += 1
      return
    }
    if (senderCheck.reason === 'SENDER_THRESHOLD_REACHED') {
      // Not a failure: the batch pauses and the item waits for the next
      // workspace-local day instead of being reclaimed every tick.
      const deferred = await transition({
        state: WorkItemState.PENDING,
        runAfter: nextWorkspaceMidnight(new Date(), workspace?.timezone ?? 'UTC'),
        lastError: senderCheck.reason,
        claimedBy: null,
        leaseExpiresAt: null,
      })
      if (deferred) {
        await pauseForThreshold(item, senderCheck.sender?.name ?? 'This sender', senderCheck.dailyLimit)
        result.skipped += 1
      }
      return
    }
    if (await finish(WorkItemState.FAILED, senderCheck.reason)) {
      await markStepStopped(item, senderCheck.reason ?? 'SENDER_INACTIVE')
      result.failed += 1
    }
    return
  }

  // ── fence: prove the claim is still ours before sending ───────────────
  // Renewing here both extends the lease across the provider call and
  // detects a reclaim that happened during the checks above. A worker that
  // lost its item must not send: the new owner will.
  if (!(await renewWorkItemLease(id, workerId))) {
    console.warn(`[worker] Lost claim on work item ${id} before sending; not sending`)
    result.stale += 1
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
    // #32: attempt-scoped key. A definite FAILED attempt increments
    // `attempts`, so its retry gets a fresh key and can actually resend
    // (reusing the base key returned the FAILED log forever). An UNCERTAIN
    // attempt does not increment attempts, so a replay reuses the same key
    // and dispatch returns UNCERTAIN instead of duplicating the message.
    idempotencyKey: `${item.idempotencyKey}:attempt:${item.attempts}`,
  })

  if (dispatched.outcome === SendOutcome.UNCERTAIN) {
    // Never retried automatically: the message may already have gone out.
    const held = await transition({
      state: WorkItemState.UNCERTAIN,
      lastError: dispatched.error ?? 'Provider outcome unknown',
      emailLogId: dispatched.emailLogId ?? null,
      claimedBy: null,
      leaseExpiresAt: null,
    })
    if (held) {
      result.uncertain += 1
      // #34: uncertain is terminal for this recipient's sequence — later
      // steps are skipped and the batch can settle instead of sticking
      // PENDING forever. Reconciliation may still resolve the send itself.
      await markStepFailed(item, `UNCERTAIN: ${dispatched.error ?? 'Provider outcome unknown'}`)
    }
    return
  }

  if (dispatched.ok && dispatched.emailLogId) {
    const held = await transition({
      state: WorkItemState.SUCCEEDED,
      emailLogId: dispatched.emailLogId,
      claimedBy: null,
      leaseExpiresAt: null,
    })
    // Even if the claim was lost mid-send (edit/cancel/reclaim), Gmail
    // accepted this step: record it sent (conditional PENDING→SENT in
    // recordStepSent) so a later re-approval cannot send it again.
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
    if (held) result.sent += 1
    return
  }

  // ── deferrals that must not consume an attempt or kill the step ────────
  if (
    dispatched.reason === 'GMAIL_DISCONNECTED' ||
    dispatched.reason === 'GMAIL_AUTH_EXPIRED'
  ) {
    // Block until the owner reconnects; the step stays pending.
    const held = await transition({
      state: WorkItemState.PENDING,
      lastError: dispatched.reason,
      runAfter: new Date(Date.now() + 15 * 60_000),
      claimedBy: null,
      leaseExpiresAt: null,
    })
    if (held) result.skipped += 1
    return
  }
  if (
    dispatched.reason === 'SENDER_THRESHOLD_REACHED' ||
    dispatched.reason === 'GMAIL_DAILY_LIMIT'
  ) {
    const ws = await prisma.workspace.findUnique({
      where: { id: item.workspaceId },
      select: { timezone: true },
    })
    const held = await transition({
      state: WorkItemState.PENDING,
      lastError: dispatched.reason,
      runAfter: nextWorkspaceMidnight(new Date(), ws?.timezone ?? 'UTC'),
      claimedBy: null,
      leaseExpiresAt: null,
    })
    if (held) {
      await pauseForThreshold(item, 'This sender', undefined)
      result.skipped += 1
    }
    return
  }

  // ── classified failure: retry only what is worth retrying ──────────────
  const classification = classifyFailure(dispatched.reason, dispatched.error)
  const attempts = item.attempts + 1

  if (classification.retryable && attempts < item.maxAttempts) {
    const held = await transition({
      state: WorkItemState.PENDING,
      attempts,
      lastError: dispatched.error ?? classification.reason,
      runAfter: new Date(Date.now() + Math.max(classification.backoffMs(attempts), dispatched.retryAfterMs ?? 0)),
      claimedBy: null,
      leaseExpiresAt: null,
    })
    if (held) result.skipped += 1
    return
  }

  const held = await transition({
    state: WorkItemState.FAILED,
    attempts,
    lastError: dispatched.error ?? classification.reason,
    emailLogId: dispatched.emailLogId ?? null,
    claimedBy: null,
    leaseExpiresAt: null,
  })
  if (!held) return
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
    where: {
      recipientId: recipient.id,
      stepNumber: item.batchStepNumber,
      state: RecipientStepState.PENDING,
    },
    data: { state: RecipientStepState.FAILED, stopReason: error.slice(0, 200) },
  })
  // #34: terminal propagation — later steps can never run after a failed or
  // uncertain step, so skip them now; otherwise they stay PENDING and the
  // batch can never complete.
  await prisma.batchRecipientStep.updateMany({
    where: {
      recipientId: recipient.id,
      stepNumber: { gt: item.batchStepNumber },
      state: RecipientStepState.PENDING,
    },
    data: { state: RecipientStepState.SKIPPED, stopReason: 'PREVIOUS_STEP_FAILED' },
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
  dailyLimit?: number,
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

  const paused = await prisma.outreachBatch.updateMany({
    where: {
      id: item.batchId,
      state: { in: [BatchState.SCHEDULED, BatchState.SENDING, BatchState.APPROVED] },
    },
    data: {
      state: BatchState.PAUSED_SENDER_CHANGE_REQUIRED,
      pausedReason: 'SENDER_THRESHOLD_REACHED',
    },
  })
  if (paused.count !== 1) return

  const day = new Date().toISOString().slice(0, 10)
  await notifyUser({
    brandId: item.brandId,
    workspaceId: item.workspaceId,
    userId: item.ownerId,
    type: 'SENDER_THRESHOLD_REACHED',
    severity: 'WARNING',
    title: 'Daily sender limit reached',
    message: `${senderName} reached its daily limit${dailyLimit !== undefined ? ` of ${dailyLimit} sends` : ''} today.`,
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
      `“${batch.name}” paused: ${senderName} reached its daily limit${dailyLimit !== undefined ? ` of ${dailyLimit} sends` : ''}. ` +
      'Choose another sender assigned to you, or wait for the daily reset.',
    href: `/batches/${batch.id}`,
    dedupeKey: `sender-change:${batch.id}:${day}`,
  })
}
