import { prisma } from './client'
import type { WebhookLog } from '@prisma/client'

export type CreateWebhookLogInput = {
  provider: string
  eventType: string
  payload: object
  emailId?: string
}

export async function createWebhookLog(data: CreateWebhookLogInput): Promise<WebhookLog | null> {
  try {
    return await prisma.webhookLog.create({ data })
  } catch (error) {
    console.error('[webhook-logs:createWebhookLog]', error)
    return null
  }
}

export async function getUnprocessedWebhookLogs(limit = 50): Promise<WebhookLog[]> {
  try {
    return await prisma.webhookLog.findMany({
      where: { processed: false },
      orderBy: { receivedAt: 'asc' },
      take: limit,
    })
  } catch (error) {
    console.error('[webhook-logs:getUnprocessedWebhookLogs]', error)
    return []
  }
}

export async function markWebhookLogProcessed(
  id: string,
  processorMs: number,
): Promise<WebhookLog | null> {
  try {
    return await prisma.webhookLog.update({
      where: { id },
      data: { processed: true, processedAt: new Date(), processorMs },
    })
  } catch (error) {
    console.error('[webhook-logs:markWebhookLogProcessed]', error)
    return null
  }
}

export async function markWebhookLogFailed(id: string, errorMessage: string): Promise<WebhookLog | null> {
  try {
    return await prisma.webhookLog.update({
      where: { id },
      data: { error: errorMessage },
    })
  } catch (error) {
    console.error('[webhook-logs:markWebhookLogFailed]', error)
    return null
  }
}

export async function getWebhookLogsByProvider(
  provider: string,
  limit = 20,
): Promise<WebhookLog[]> {
  try {
    return await prisma.webhookLog.findMany({
      where: { provider },
      orderBy: { receivedAt: 'desc' },
      take: limit,
    })
  } catch (error) {
    console.error('[webhook-logs:getWebhookLogsByProvider]', error)
    return []
  }
}
