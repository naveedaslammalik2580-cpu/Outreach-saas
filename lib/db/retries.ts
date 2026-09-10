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

export async function markRetrySuccess(id: string): Promise<EmailRetry | null> {
  try {
    return await prisma.emailRetry.update({
      where: { id },
      data: { success: true, triedAt: new Date() },
    })
  } catch (error) {
    console.error('[retries:markRetrySuccess]', error)
    return null
  }
}

export async function markRetryFailed(id: string, errorMessage: string): Promise<EmailRetry | null> {
  try {
    return await prisma.emailRetry.update({
      where: { id },
      data: { triedAt: new Date(), error: errorMessage },
    })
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
