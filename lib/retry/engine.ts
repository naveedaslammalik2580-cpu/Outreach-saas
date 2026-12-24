import { prisma } from '@/lib/db/client'
import {
  createEmailRetry,
  getPendingRetriesForWorker,
  getRetriesByEmailLogForWorker,
  markRetrySuccess,
  markRetryFailed,
} from '@/lib/db/retries'
import { createDeadLetter } from '@/lib/db/deadLetters'
import { retryIdempotencyKey, sendEmail } from '@/lib/email/sender'
import { EmailSource, SendOutcome } from '@prisma/client'
import { shouldRetry, getNextRetryDate } from './backoff'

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

export async function scheduleFailedEmailRetries(): Promise<ScheduleRetriesResult> {
  const result: ScheduleRetriesResult = {
    scheduled: 0,
    alreadyScheduled: 0,
    maxAttemptsReached: 0,
  }

  // Only retry standalone failures. The batch worker owns sequence retries.
  // Historical campaign and uncertain sends must never be replayed here.
  const failedLogs = await prisma.emailLog.findMany({
    where: {
      status: 'FAILED',
      outcome: SendOutcome.FAILED,
      // Retired-provider history must not seed retries on a different service.
      provider: 'gmail',
      campaignId: null,
      batchId: null,
      source: { notIn: [EmailSource.SEQUENCE_INITIAL, EmailSource.SEQUENCE_FOLLOWUP, EmailSource.CAMPAIGN] },
    },
    select: { id: true },
  })

  for (const log of failedLogs) {
    const existingRetries = await getRetriesByEmailLogForWorker(log.id)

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

      if (sendResult.success) {
        await markRetrySuccess(retry.id)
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
        const PERMANENT_REASONS = new Set([
          'LEAD_NOT_FOUND', 'LEAD_WRONG_BRAND', 'BRAND_ACCESS_DENIED',
          'WORKSPACE_NOT_FOUND', 'SENDER_NOT_FOUND', 'SENDER_NOT_ASSIGNED',
          'SENDER_INACTIVE', 'LEAD_UNSUBSCRIBED', 'LEAD_SUPPRESSED',
          'EMAIL_SUPPRESSED', 'INVALID_EMAIL', 'LEAD_REPLIED',
        ])
        if (sendResult.reason && PERMANENT_REASONS.has(sendResult.reason)) {
          await createDeadLetter({
            emailLogId: originalLog.id,
            lastError: `${sendResult.reason}: ${errorMsg}`,
            attempts: retry.attemptNumber,
          })
          continue
        }

        const nextAttempt = retry.attemptNumber + 1
        if (shouldRetry(nextAttempt)) {
          const rescheduled = await createEmailRetry({
            emailLogId: originalLog.id,
            attemptNumber: nextAttempt,
            scheduledAt: getNextRetryDate(nextAttempt),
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

      // H-13: nested try/catch so result.failed++ always executes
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
