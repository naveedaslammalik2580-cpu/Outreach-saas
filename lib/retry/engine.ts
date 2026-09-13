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
import { SendOutcome } from '@prisma/client'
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

  const failedLogs = await prisma.emailLog.findMany({
    where: { status: 'FAILED', campaignId: null },
    select: { id: true },
  })

  for (const log of failedLogs) {
    const existingRetries = await getRetriesByEmailLogForWorker(log.id)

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
        sentById: originalLog.sentById,
        campaignId: originalLog.campaignId ?? undefined,
        senderAccountId: originalLog.senderAccountId,
        source: originalLog.source,
        idempotencyKey: retryIdempotencyKey(originalLog.id, retry.attemptNumber),
      })

      if (sendResult.success) {
        await markRetrySuccess(retry.id)
        await prisma.emailLog.update({
          where: { id: originalLog.id },
          data: { status: 'SENT' },
        })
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
