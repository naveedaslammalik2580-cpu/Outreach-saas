import {
  markEmailOpened,
  markEmailClicked,
  markEmailBounced,
  markEmailReplied,
} from '@/lib/db/emails'
import { markWebhookLogProcessed, markWebhookLogFailed } from '@/lib/db/webhook-logs'

export type NormalisedEventType =
  | 'opened'
  | 'clicked'
  | 'bounced'
  | 'replied'
  | 'delivered'
  | 'failed'
  | 'unknown'

export type NormalisedEvent = {
  emailId: string | null
  eventType: NormalisedEventType
  provider: string
  rawPayload: Record<string, unknown>
}

export function normaliseWebhookPayload(
  provider: string,
  payload: Record<string, unknown>,
): NormalisedEvent {
  const emailId = (payload['emailId'] as string | undefined) ?? null
  let eventType: NormalisedEventType = 'unknown'

  switch (provider) {
    case 'sendgrid': {
      const raw = ((payload['event'] as string) ?? '').toLowerCase()
      const map: Record<string, NormalisedEventType> = {
        open: 'opened',
        click: 'clicked',
        bounce: 'bounced',
        delivered: 'delivered',
        deferred: 'failed',
        dropped: 'failed',
        spamreport: 'bounced',
        unsubscribe: 'unknown',
      }
      eventType = map[raw] ?? 'unknown'
      break
    }
    case 'resend': {
      const raw = ((payload['type'] as string) ?? '').toLowerCase()
      const map: Record<string, NormalisedEventType> = {
        'email.opened': 'opened',
        'email.clicked': 'clicked',
        'email.bounced': 'bounced',
        'email.delivered': 'delivered',
        'email.complained': 'bounced',
      }
      eventType = map[raw] ?? 'unknown'
      break
    }
    case 'mailgun': {
      const raw = ((payload['event'] as string) ?? '').toLowerCase()
      const map: Record<string, NormalisedEventType> = {
        opened: 'opened',
        clicked: 'clicked',
        bounced: 'bounced',
        delivered: 'delivered',
        failed: 'failed',
        complained: 'bounced',
      }
      eventType = map[raw] ?? 'unknown'
      break
    }
    case 'postmark': {
      const raw = ((payload['RecordType'] as string) ?? '').toLowerCase()
      const map: Record<string, NormalisedEventType> = {
        open: 'opened',
        click: 'clicked',
        bounce: 'bounced',
        delivery: 'delivered',
        spamcomplaint: 'bounced',
      }
      eventType = map[raw] ?? 'unknown'
      break
    }
    default: {
      const raw = (
        (payload['eventType'] as string) ??
        (payload['event'] as string) ??
        ''
      ).toLowerCase()
      const knownTypes: NormalisedEventType[] = [
        'opened',
        'clicked',
        'bounced',
        'replied',
        'delivered',
        'failed',
      ]
      eventType = (knownTypes.find((t) => t === raw) as NormalisedEventType | undefined) ?? 'unknown'
      break
    }
  }

  return { emailId, eventType, provider, rawPayload: payload }
}

export async function applyWebhookEvent(
  event: NormalisedEvent,
  webhookLogId: string,
): Promise<{ success: boolean; error?: string }> {
  const startedAt = Date.now()

  try {
    if (event.emailId) {
      switch (event.eventType) {
        case 'opened':
          await markEmailOpened(event.emailId)
          break
        case 'clicked':
          await markEmailClicked(event.emailId)
          break
        case 'bounced':
          await markEmailBounced(event.emailId)
          break
        case 'replied':
          await markEmailReplied(event.emailId)
          break
        case 'delivered':
        case 'failed':
        case 'unknown':
          break
      }
    }

    await markWebhookLogProcessed(webhookLogId, Date.now() - startedAt)
    return { success: true }
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : 'Processing failed'
    console.error('[webhooks:processor] applyWebhookEvent failed:', err)
    await markWebhookLogFailed(webhookLogId, errorMsg)
    return { success: false, error: errorMsg }
  }
}
