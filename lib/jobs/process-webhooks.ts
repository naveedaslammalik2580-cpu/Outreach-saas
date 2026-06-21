import { prisma } from '@/lib/db/client'
import { markEmailOpened, markEmailReplied, markEmailClicked, markEmailBounced } from '@/lib/db/emails'
import { markWebhookProcessed } from '@/lib/db/webhooks'
import { runJob } from './runner'
import type { JobContext } from './types'

export async function processWebhooksJob(ctx: JobContext) {
  return runJob('process-webhooks', ctx, async () => {
    const events = await prisma.webhookEvent.findMany({
      where: { processed: false },
      orderBy: { receivedAt: 'asc' },
      take: 50,
    })

    let processed = 0
    let failed = 0
    let skipped = 0

    for (const event of events) {
      try {
        if (!event.emailId) {
          skipped++
          await markWebhookProcessed(event.id)
          continue
        }

        const eventType = event.eventType.toLowerCase()

        switch (eventType) {
          case 'opened':
            await markEmailOpened(event.emailId)
            break
          case 'clicked':
            await markEmailClicked(event.emailId)
            break
          case 'bounced':
          case 'complaint':
            await markEmailBounced(event.emailId)
            break
          case 'replied':
            await markEmailReplied(event.emailId)
            break
          case 'delivered':
            break
          default:
            console.warn(`[job:process-webhooks] Unknown event type: ${eventType}`)
            skipped++
        }

        await markWebhookProcessed(event.id)
        processed++
      } catch (err) {
        console.error(`[job:process-webhooks] Event ${event.id} failed:`, err)
        failed++
      }
    }

    return { processed, failed, skipped, total: events.length }
  })
}
