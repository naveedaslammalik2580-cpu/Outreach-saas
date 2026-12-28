import { prisma } from '@/lib/db/client'
import {
  claimRetry,
  createEmailRetry,
  deferClaimedRetry,
  getPendingRetriesForWorker,
  markRetrySuccess,
  markRetryFailed,
} from '@/lib/db/retries'
import { createDeadLetter } from '@/lib/db/deadLetters'
import { retryIdempotencyKey, sendEmail } from '@/lib/email/sender'
import { EmailSource, SendOutcome } from '@prisma/client'
import { shouldRetry, getNextRetryDate } from './backoff'
import { MAX_RETRY_ATTEMPTS } from './constants'

export type ScheduleRetriesResult = {
  scheduled: number
  alreadyScheduled: number
  maxAttemptsReached: number
}

export type ExecuteRetriesResult = {
  total: number
  succeeded: number
  failed: number
  rescheduled: number
  /** Attempts skipped because acceptance is unknown, or newly unknown. */
  uncertain: number
}

/** Failures older than this are history, not work: never resurrect them. */
const SCHEDULE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
/** One tick schedules at most this many, oldest first; the rest next tick. */
const SCHEDULE_BATCH_LIMIT = 200
/** Deferral when the refusal carries no retryAfterMs of its own. */
const DEFER_DEFAULT_MS = 15 * 60 * 1000

/**
 * Permanent refusals: will fail identically forever, so dead-letter now
 * instead of churning through every backoff attempt. Includes the
 * dispatch/sendEmail reason codes (INVALID_RECIPIENT, SUPPRESSED,
 * PROVIDER_REJECTED, LEAD_BOUNCED/COMPLAINED/INVALID) alongside the older
 * lead/sender policy codes.
 */
const PERMANENT_REASONS = new Set([
  'LEAD_NOT_FOUND', 'LEAD_WRONG_BRAND', 'BRAND_ACCESS_DENIED',
  'WORKSPACE_NOT_FOUND', 'SENDER_NOT_FOUND', 'SENDER_NOT_ASSIGNED',
  'SENDER_INACTIVE', 'LEAD_UNSUBSCRIBED', 'LEAD_SUPPRESSED',
  'EMAIL_SUPPRESSED', 'INVALID_EMAIL', 'LEAD_REPLIED',
  'LEAD_BOUNCED', 'LEAD_COMPLAINED', 'LEAD_INVALID',
  'INVALID_RECIPIENT', 'SUPPRESSED', 'PROVIDER_REJECTED',
])

/**
 * Refusals that say nothing about this message — the mailbox is gone, its
 * daily allowance is spent, or delivery is switched off. The attempt is not
 * consumed: the same retry row is unclaimed and rescheduled, so a mailbox
 * reconnect or the daily reset lets the original attempt proceed.
 */
const DEFER_REASONS = new Set([
  'GMAIL_DISCONNECTED', 'GMAIL_AUTH_EXPIRED', 'GMAIL_DAILY_LIMIT',
  'SENDER_THRESHOLD_REACHED', 'DELIVERY_DISABLED',
])

export async function scheduleFailedEmailRetries(): Promise<ScheduleRetriesResult> {
  const result: ScheduleRetriesResult = {
    scheduled: 0,
    alreadyScheduled: 0,
    maxAttemptsReached: 0,
  }

  // Only retry standalone failures. The batch worker owns sequence retries.
  // Historical campaign and uncertain sends must never be replayed here.
  // Bounded: at most 7 days old, 200 oldest first per tick, dead-lettered
  // logs excluded in the query itself — an exhausted log must not be
  // recounted (and its dead letter re-upserted) on every tick forever.
  // Retries and the dead letter ride along in this one query; the previous
  // per-log retry lookup was an N+1 over every failed log in the table.
  const failedLogs = await prisma.emailLog.findMany({
    where: {
      status: 'FAILED',
      outcome: SendOutcome.FAILED,
      // Retired-provider history must not seed retries on a different service.
      provider: 'gmail',
      campaignId: null,
      batchId: null,
      // Scheduled one-offs have their own durable worker and retry budget.
      OR: [{ idempotencyKey: null }, { NOT: { idempotencyKey: { startsWith: 'scheduled:' } } }],
      source: { notIn: [EmailSource.SEQUENCE_INITIAL, EmailSource.SEQUENCE_FOLLOWUP, EmailSource.CAMPAIGN] },
      createdAt: { gte: new Date(Date.now() - SCHEDULE_MAX_AGE_MS) },
      deadLetter: { is: null },
    },
    select: {
      id: true,
      retries: {
        select: { attemptNumber: true, triedAt: true, success: true, error: true },
        orderBy: { attemptNumber: 'asc' },
      },
      deadLetter: { select: { id: true } },
    },
    orderBy: { createdAt: 'asc' },
    take: SCHEDULE_BATCH_LIMIT,
  })
  if (failedLogs.length === 0) return result

  // A retry attempt whose own EmailLog was ACCEPTED (or is UNCERTAIN) closes
  // the original failure even when marking the retry row succeeded failed
  // after the send — without this, that bookkeeping failure rescheduled and
  // resent a message the provider already took. Retry-attempt logs are
  // keyed `retry:<logId>:<attempt>` and have no relation back to the
  // original, so this is one batched lookup over every candidate key.
  const attemptKeys = failedLogs.flatMap((log) =>
    Array.from({ length: MAX_RETRY_ATTEMPTS }, (_, i) => retryIdempotencyKey(log.id, i + 1)),
  )
  const settledAttempts = await prisma.emailLog.findMany({
    where: {
      idempotencyKey: { in: attemptKeys },
      outcome: { in: [SendOutcome.ACCEPTED, SendOutcome.UNCERTAIN] },
    },
    select: { idempotencyKey: true },
  })
  const settledKeys = new Set(settledAttempts.map((row) => row.idempotencyKey))

  for (const log of failedLogs) {
    // Belt and braces with the query filter above.
    if (log.deadLetter) continue
    const existingRetries = log.retries

    const attemptSettled = Array.from({ length: MAX_RETRY_ATTEMPTS }, (_, i) =>
      settledKeys.has(retryIdempotencyKey(log.id, i + 1)),
    ).some(Boolean)
    if (attemptSettled) continue

    // A retry that already succeeded closes the original failure; without
    // this the FAILED original was rescheduled and resent again.
    if (existingRetries.some((r) => r.success)) continue
    const hasPending = existingRetries.some((r) => r.triedAt === null && !r.success)
    if (hasPending) {
      result.alreadyScheduled++
      continue
    }

    const nextAttempt = existingRetries.length + 1
    if (!shouldRetry(nextAttempt)) {
      result.maxAttemptsReached++
      // H-06: move exhausted emails to the dead-letter table so operators can
      // inspect them instead of the record silently disappearing from retries.
      // The query excludes logs that already have a dead letter, so this
      // fires once per log, not once per tick.
      const lastError = existingRetries.at(-1)?.error ?? 'Max retries exhausted'
      await createDeadLetter({
        emailLogId: log.id,
        lastError,
        attempts: existingRetries.length,
      })
      continue
    }

    const scheduled = await createEmailRetry({
      emailLogId: log.id,
      attemptNumber: nextAttempt,
      scheduledAt: getNextRetryDate(nextAttempt),
    })

    if (scheduled) result.scheduled++
  }

  return result
}

export async function executePendingRetries(): Promise<ExecuteRetriesResult> {
  const result: ExecuteRetriesResult = {
    total: 0,
    succeeded: 0,
    failed: 0,
    rescheduled: 0,
    uncertain: 0,
  }

  const pendingRetries = await getPendingRetriesForWorker(50)
  result.total = pendingRetries.length

  for (const retry of pendingRetries) {
    try {
      // Atomic claim before anything else: only the run that moves the row
      // from untried to claimed may dispatch it. A concurrent run (cron +
      // manual, or two instances) loses the claim and skips the row, so the
      // same attempt can never be sent twice. `total` counts rows fetched;
      // a lost claim lands in none of the outcome counters.
      if (!(await claimRetry(retry.id))) continue

      const originalLog = await prisma.emailLog.findUnique({
        where: { id: retry.emailLogId },
      })

      if (!originalLog) {
        // H-13: wrap markRetryFailed in its own try/catch so result.failed++ always runs
        try {
          await markRetryFailed(retry.id, 'Original email log not found')
        } catch (markErr) {
          console.error(`[retry:engine] markRetryFailed threw for retry ${retry.id}:`, markErr)
        }
        result.failed++
        continue
      }

      if (originalLog.idempotencyKey?.startsWith('scheduled:')) {
        await markRetryFailed(retry.id, 'Scheduled send is managed by the sending worker')
        result.failed++
        continue
      }

      // A message whose provider outcome was never resolved must not be
      // resent: it may already have been delivered. It stays parked until
      // reconciliation establishes non-acceptance.
      if (originalLog.outcome === SendOutcome.UNCERTAIN) {
        try {
          await markRetryFailed(
            retry.id,
            'Original send outcome is UNCERTAIN; awaiting reconciliation before any resend',
          )
        } catch (markErr) {
          console.error(`[retry:engine] markRetryFailed threw for retry ${retry.id}:`, markErr)
        }
        result.uncertain++
        continue
      }

      // Recheck the original is still a clean failure. It may have been
      // reconciled, replied to, or otherwise settled since this retry was
      // scheduled; anything but FAILED+FAILED is not ours to resend.
      if (originalLog.status !== 'FAILED' || originalLog.outcome !== SendOutcome.FAILED) {
        try {
          await markRetryFailed(
            retry.id,
            `Original log is ${originalLog.status}/${originalLog.outcome}, no longer a failed send`,
          )
        } catch (markErr) {
          console.error(`[retry:engine] markRetryFailed threw for retry ${retry.id}:`, markErr)
        }
        result.failed++
        continue
      }

      // #32: defence in depth for retries scheduled before the filter above
      // existed — never resend batch/campaign work from this engine.
      if (originalLog.batchId || originalLog.campaignId || originalLog.source === EmailSource.CAMPAIGN) {
        try {
          await markRetryFailed(retry.id, 'Standalone retries cannot send batch steps or retired campaigns')
        } catch (markErr) {
          console.error(`[retry:engine] markRetryFailed threw for retry ${retry.id}:`, markErr)
        }
        result.failed++
        continue
      }

      if (originalLog.provider !== 'gmail') {
        await markRetryFailed(retry.id, 'Original sending provider is no longer available')
        result.failed++
        continue
      }

      if (!originalLog.senderAccountId) {
        try {
          await markRetryFailed(retry.id, 'No sender account on original log')
        } catch (markErr) {
          console.error(`[retry:engine] markRetryFailed threw for retry ${retry.id}:`, markErr)
        }
        result.failed++
        continue
      }

      // A lead who has since replied must not be chased by a retry of the
      // message they answered. Dead-letter rather than reschedule: a reply
      // does not un-happen.
      const lead = await prisma.lead.findUnique({
        where: { id: originalLog.leadId },
        select: { repliedAt: true },
      })
      if (lead?.repliedAt) {
        try {
          await markRetryFailed(retry.id, 'LEAD_REPLIED: lead has replied since the original send')
        } catch (markErr) {
          console.error(`[retry:engine] markRetryFailed threw for retry ${retry.id}:`, markErr)
        }
        await createDeadLetter({
          emailLogId: originalLog.id,
          lastError: 'LEAD_REPLIED: lead has replied since the original send',
          attempts: retry.attemptNumber,
        })
        result.failed++
        continue
      }

      // Routed through the shared dispatch service, so a retry re-checks
      // suppression, ownership, sender eligibility and the daily counter as
      // they stand now — not as they stood when the original was queued.
      const sendResult = await sendEmail({
        to: originalLog.to,
        subject: originalLog.subject,
        body: originalLog.body,
        leadId: originalLog.leadId,
        sentById: originalLog.actingUserId ?? originalLog.sentById,
        senderAccountId: originalLog.senderAccountId,
        source: originalLog.source,
        idempotencyKey: retryIdempotencyKey(originalLog.id, retry.attemptNumber),
      })
      // Reason-code contract: dispatch/sendEmail refusals may carry how
      // long to wait before trying again.
      const retryAfterMs = sendResult.retryAfterMs

      if (sendResult.success) {
        const marked = await markRetrySuccess(retry.id)
        if (!marked) {
          // Sent, but the bookkeeping write did not land. The scheduler's
          // accepted-retry-log check (idempotencyKey retry:<id>:<attempt>)
          // is what stops this becoming a duplicate send; log loudly so
          // the unrecorded success is visible.
          console.error(
            `[retry:engine] retry ${retry.id} sent but markRetrySuccess did not apply; ` +
              'scheduler accepted-log check must prevent a resend',
          )
        }
        // The original log stays FAILED — it is the record of that attempt;
        // the successful retry has its own log. (Flipping it to SENT both
        // falsified history and hid it from the scheduler by accident.)
        result.succeeded++
      } else if (sendResult.uncertain) {
        // Newly uncertain: do not reschedule, do not fall back to the other
        // provider, do not count it as a clean failure.
        try {
          await markRetryFailed(retry.id, 'Provider outcome unknown; awaiting reconciliation')
        } catch (markErr) {
          console.error(`[retry:engine] markRetryFailed threw for retry ${retry.id}:`, markErr)
        }
        result.uncertain++
      } else {
        const errorMsg = sendResult.error ?? 'Send failed'
        const reason = sendResult.reason

        // Defer, don't count: the mailbox/limit/delivery switch refused,
        // not the message. Unclaim this same row and reschedule it, so the
        // attempt survives until the mailbox is back or the day resets.
        if (reason && DEFER_REASONS.has(reason)) {
          const waitMs = Math.min(
            Math.max(retryAfterMs ?? DEFER_DEFAULT_MS, 60_000),
            24 * 60 * 60 * 1000,
          )
          const deferred = await deferClaimedRetry(
            retry.id,
            new Date(Date.now() + waitMs),
            `${reason}: ${errorMsg}`,
          )
          if (deferred) {
            result.rescheduled++
          } else {
            console.error(`[retry:engine] defer of retry ${retry.id} did not apply`)
            result.failed++
          }
          continue
        }

        // H-13: guard so result.failed++ runs even if markRetryFailed throws
        try {
          await markRetryFailed(retry.id, errorMsg)
        } catch (markErr) {
          console.error(`[retry:engine] markRetryFailed threw for retry ${retry.id}:`, markErr)
        }
        result.failed++

        // #33: permanent refusals (suppressed, unsubscribed, invalid lead,
        // access denied…) will fail identically forever — dead-letter now
        // instead of churning through every backoff attempt.
        if (reason && PERMANENT_REASONS.has(reason)) {
          await createDeadLetter({
            emailLogId: originalLog.id,
            lastError: `${reason}: ${errorMsg}`,
            attempts: retry.attemptNumber,
          })
          continue
        }

        const nextAttempt = retry.attemptNumber + 1
        if (shouldRetry(nextAttempt)) {
          const rescheduled = await createEmailRetry({
            emailLogId: originalLog.id,
            attemptNumber: nextAttempt,
            // A provider-supplied wait (e.g. GMAIL_RATE_LIMITED) wins over
            // the generic backoff; never sooner than a minute out.
            scheduledAt:
              retryAfterMs !== undefined
                ? new Date(Date.now() + Math.max(retryAfterMs, 60_000))
                : getNextRetryDate(nextAttempt),
          })
          if (rescheduled) result.rescheduled++
        } else {
          // H-06: all retry attempts exhausted — move to dead-letter queue
          await createDeadLetter({
            emailLogId: originalLog.id,
            lastError: errorMsg,
            attempts: retry.attemptNumber,
          })
        }
      }
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : 'Unexpected error'
      console.error(`[retry:engine] Retry ${retry.id} failed:`, err)

      // H-13: nested try/catch so result.failed++ always executes. The row
      // was claimed before the throw (or the claim itself failed safe), and
      // markRetryFailed is conditional on that claim.
      try {
        await markRetryFailed(retry.id, errorMsg)
      } catch (markErr) {
        console.error(`[retry:engine] markRetryFailed threw for retry ${retry.id}:`, markErr)
      }
      result.failed++
    }
  }

  return result
}
