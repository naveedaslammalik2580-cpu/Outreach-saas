import { prisma } from '@/lib/db/client'
import {
  createEmailRetry,
  getPendingRetries,
  getRetriesByEmailLog,
  markRetrySuccess,
  markRetryFailed,
} from '@/lib/db/retries'
import { sendEmail } from '@/lib/email/sender'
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
}

export async function scheduleFailedEmailRetries(): Promise<ScheduleRetriesResult> {
  const result: ScheduleRetriesResult = {
    scheduled: 0,
    alreadyScheduled: 0,
    maxAttemptsReached: 0,
  }

  const failedLogs = await prisma.emailLog.findMany({
    where: { status: 'FAILED' },
    select: { id: true },
  })

  for (const log of failedLogs) {
    const existingRetries = await getRetriesByEmailLog(log.id)

    const hasPending = existingRetries.some((r) => r.triedAt === null && !r.success)
    if (hasPending) {
      result.alreadyScheduled++
      continue
    }

    const nextAttempt = existingRetries.length + 1
    if (!shouldRetry(nextAttempt)) {
      result.maxAttemptsReached++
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
  }

  const pendingRetries = await getPendingRetries(50)
  result.total = pendingRetries.length

  for (const retry of pendingRetries) {
    try {
      const originalLog = await prisma.emailLog.findUnique({
        where: { id: retry.emailLogId },
      })

      if (!originalLog) {
        await markRetryFailed(retry.id, 'Original email log not found')
        result.failed++
        continue
      }

      if (!originalLog.senderAccountId) {
        await markRetryFailed(retry.id, 'No sender account on original log')
        result.failed++
        continue
      }

      const sendResult = await sendEmail({
        to: originalLog.to,
        subject: originalLog.subject,
        body: originalLog.body,
        leadId: originalLog.leadId,
        sentById: originalLog.sentById,
        campaignId: originalLog.campaignId ?? undefined,
        senderAccountId: originalLog.senderAccountId,
      })

      if (sendResult.success) {
        await markRetrySuccess(retry.id)
        await prisma.emailLog.update({
          where: { id: originalLog.id },
          data: { status: 'SENT' },
        })
        result.succeeded++
      } else {
        const errorMsg = sendResult.error ?? 'Send failed'
        await markRetryFailed(retry.id, errorMsg)
        result.failed++

        const nextAttempt = retry.attemptNumber + 1
        if (shouldRetry(nextAttempt)) {
          const rescheduled = await createEmailRetry({
            emailLogId: originalLog.id,
            attemptNumber: nextAttempt,
            scheduledAt: getNextRetryDate(nextAttempt),
          })
          if (rescheduled) result.rescheduled++
        }
      }
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : 'Unexpected error'
      console.error(`[retry:engine] Retry ${retry.id} failed:`, err)
      await markRetryFailed(retry.id, errorMsg)
      result.failed++
    }
  }

  return result
}
