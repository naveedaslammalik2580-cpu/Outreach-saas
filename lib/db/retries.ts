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

export async function getPendingRetries(limit = 50): Promise<EmailRetry[]> {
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
    console.error('[retries:getPendingRetries]', error)
    return []
  }
}

export async function getRetriesByEmailLog(emailLogId: string): Promise<EmailRetry[]> {
  try {
    return await prisma.emailRetry.findMany({
      where: { emailLogId },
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
