import { prisma } from './client'

export async function createWebhookEvent(data: {
  provider: string
  eventType: string
  payload: object
  emailId?: string
}) {
  try {
    return await prisma.webhookEvent.create({ data })
  } catch (error) {
    console.error('[webhooks:createWebhookEvent]', error)
    return null
  }
}

export async function getUnprocessedWebhookEvents() {
  try {
    return await prisma.webhookEvent.findMany({
      where: { processed: false },
      orderBy: { receivedAt: 'asc' },
      take: 50,
    })
  } catch (error) {
    console.error('[webhooks:getUnprocessedWebhookEvents]', error)
    return null
  }
}

export async function markWebhookProcessed(id: string) {
  try {
    return await prisma.webhookEvent.update({
      where: { id },
      data: { processed: true },
    })
  } catch (error) {
    console.error('[webhooks:markWebhookProcessed]', error)
    return null
  }
}
