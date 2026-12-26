import { prisma } from './client'
import type { EmailRetry } from '@prisma/client'

export type CreateEmailRetryInput = {
  emailLogId: string
  attemptNumber: number
  scheduledAt: Date
}

export async function createEmailRetry(data: CreateEmailRetryInput): Promise<EmailRetry | null> {
  try {
    return await prisma.emailRetry.create({ data })
  } catch (error) {
    console.error('[retries:createEmailRetry]', error)
    return null
  }
}

export async function getRetryById(id: string): Promise<EmailRetry | null> {
  try {
    return await prisma.emailRetry.findUnique({ where: { id } })
  } catch (error) {
    console.error('[retries:getRetryById]', error)
    return null
  }
}

/**
 * Every due retry, across every workspace.
 *
 * Deliberately unscoped, and named so that is impossible to miss at a call
 * site. The retry engine is a platform worker, not somebody acting on behalf
 * of a user: it has no actor, no workspace and no brand, so there is nothing
 * to scope it to. Only `lib/retry/engine.ts` may use this. Anything reached
 * from an HTTP handler must use `getPendingRetries`, which requires a scope.
 */
export async function getPendingRetriesForWorker(limit = 50): Promise<EmailRetry[]> {
  try {
    return await prisma.emailRetry.findMany({
      where: {
        success: false,
        triedAt: null,
        scheduledAt: { lte: new Date() },
      },
      orderBy: { scheduledAt: 'asc' },
      take: limit,
    })
  } catch (error) {
    console.error('[retries:getPendingRetriesForWorker]', error)
    return []
  }
}

/** The retry history of one message, for the same worker. Unscoped; see above. */
export async function getRetriesByEmailLogForWorker(emailLogId: string): Promise<EmailRetry[]> {
  try {
    return await prisma.emailRetry.findMany({
      where: { emailLogId },
      orderBy: { attemptNumber: 'asc' },
    })
  } catch (error) {
    console.error('[retries:getRetriesByEmailLogForWorker]', error)
    return []
  }
}

/**
 * Retries that are due.
 *
 * `scope` is required rather than optional. Without it this query read every
 * workspace's retries, because EmailRetry carries no tenant column of its own —
 * it is placed by the EmailLog it belongs to, and that is where the workspace
 * and brand live. Callers pass the workspace and the brand ids the actor may
 * see; an empty brand list matches nothing.
 */
export async function getPendingRetries(
  scope: { workspaceId: string; brandIds: string[] },
  limit = 50,
): Promise<EmailRetry[]> {
  try {
    return await prisma.emailRetry.findMany({
      where: {
        success: false,
        triedAt: null,
        scheduledAt: { lte: new Date() },
        emailLog: {
          workspaceId: scope.workspaceId,
          brandId: { in: scope.brandIds },
        },
      },
      orderBy: { scheduledAt: 'asc' },
      take: limit,
    })
  } catch (error) {
    console.error('[retries:getPendingRetries]', error)
    return []
  }
}

/**
 * The retry history of one message.
 *
 * Scoped the same way: an `emailLogId` from another tenant or another brand
 * returns an empty list rather than that message's attempts.
 */
export async function getRetriesByEmailLog(
  emailLogId: string,
  scope: { workspaceId: string; brandIds: string[] },
): Promise<EmailRetry[]> {
  try {
    return await prisma.emailRetry.findMany({
      where: {
        emailLogId,
        emailLog: {
          workspaceId: scope.workspaceId,
          brandId: { in: scope.brandIds },
        },
      },
      orderBy: { attemptNumber: 'asc' },
    })
  } catch (error) {
    console.error('[retries:getRetriesByEmailLog]', error)
    return []
  }
}

/**
 * Atomically claims a pending retry for execution.
 *
 * The conditional update is the claim: exactly one caller can move a row
 * from untried (`triedAt: null`, `success: false`) to claimed, so two
 * overlapping engine runs (cron tick + manual run, or two instances) can
 * never both dispatch the same attempt. Only the claimer proceeds; everyone
 * else sees `false` and skips the row. A database error also returns
 * `false` — not sending is the safe failure here.
 */
export async function claimRetry(id: string): Promise<boolean> {
  try {
    const { count } = await prisma.emailRetry.updateMany({
      where: { id, triedAt: null, success: false },
      data: { triedAt: new Date() },
    })
    return count === 1
  } catch (error) {
    console.error('[retries:claimRetry]', error)
    return false
  }
}

/**
 * Releases a claimed retry back to pending, rescheduled — for deferrals
 * that must not consume the attempt (mailbox disconnected, daily limit,
 * delivery disabled). Conditional on the row still being claimed and not
 * succeeded, so a row another path already settled is never resurrected.
 */
export async function deferClaimedRetry(
  id: string,
  scheduledAt: Date,
  errorMessage: string,
): Promise<boolean> {
  try {
    const { count } = await prisma.emailRetry.updateMany({
      where: { id, triedAt: { not: null }, success: false },
      data: { triedAt: null, scheduledAt, error: errorMessage },
    })
    return count === 1
  } catch (error) {
    console.error('[retries:deferClaimedRetry]', error)
    return false
  }
}

/**
 * Marks a claimed retry succeeded. Conditional on `triedAt` being set (the
 * claim), so an unclaimed row can never be flipped to success by a caller
 * that did not execute it. Returns null when the condition did not hold —
 * callers that just sent must treat that as "sent but unrecorded" and rely
 * on the scheduler's accepted-retry-log check, never on resending.
 */
export async function markRetrySuccess(id: string): Promise<EmailRetry | null> {
  try {
    const { count } = await prisma.emailRetry.updateMany({
      where: { id, triedAt: { not: null }, success: false },
      data: { success: true },
    })
    if (count !== 1) return null
    return await prisma.emailRetry.findUnique({ where: { id } })
  } catch (error) {
    console.error('[retries:markRetrySuccess]', error)
    return null
  }
}

/** Marks a claimed retry failed; conditional on the claim, as above. */
export async function markRetryFailed(id: string, errorMessage: string): Promise<EmailRetry | null> {
  try {
    const { count } = await prisma.emailRetry.updateMany({
      where: { id, triedAt: { not: null }, success: false },
      data: { error: errorMessage },
    })
    if (count !== 1) return null
    return await prisma.emailRetry.findUnique({ where: { id } })
  } catch (error) {
    console.error('[retries:markRetryFailed]', error)
    return null
  }
}

export async function getRetryCount(emailLogId: string): Promise<number> {
  try {
    return await prisma.emailRetry.count({ where: { emailLogId } })
  } catch (error) {
    console.error('[retries:getRetryCount]', error)
    return 0
  }
}

export async function deleteRetriesForEmail(emailLogId: string): Promise<number> {
  try {
    const result = await prisma.emailRetry.deleteMany({ where: { emailLogId } })
    return result.count
  } catch (error) {
    console.error('[retries:deleteRetriesForEmail]', error)
    return 0
  }
}
