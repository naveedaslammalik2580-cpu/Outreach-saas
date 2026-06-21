import { NextRequest, NextResponse } from 'next/server'
import { createWebhookEvent } from '@/lib/db'
import { createWebhookLog } from '@/lib/db/webhook-logs'
import { normaliseWebhookPayload, applyWebhookEvent } from '@/lib/webhooks/processor'
import { SUPPORTED_WEBHOOK_PROVIDERS } from '@/lib/retry/constants'
import { successResponse } from '@/lib/api/response'
import { consumeRateLimit } from '@/lib/security/rate-limiter'

function getClientIp(request: NextRequest): string {
  return (
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    request.headers.get('x-real-ip') ??
    'unknown'
  )
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const ip = getClientIp(request)
  const rl = await consumeRateLimit('webhook', ip)
  if (!rl.allowed) {
    // Return 200 so providers don't retry — but signal we didn't process it
    return successResponse({ received: false, reason: 'rate_limited' })
  }

  let payload: Record<string, unknown> = {}
  try {
    const body: unknown = await request.json()
    if (typeof body === 'object' && body !== null) {
      payload = body as Record<string, unknown>
    }
  } catch {
    // Malformed JSON — still return 200 so provider doesn't retry
    return successResponse({ received: true, processed: false })
  }

  const rawProvider = ((payload['provider'] as string) ?? 'generic').toLowerCase()
  const provider = (SUPPORTED_WEBHOOK_PROVIDERS as readonly string[]).includes(rawProvider)
    ? rawProvider
    : 'generic'

  const emailId = (payload['emailId'] as string | undefined) ?? null

  // 1. Create legacy WebhookEvent (for backwards compat with existing job)
  const eventType = (payload['event'] as string) ?? (payload['type'] as string) ?? 'unknown'
  await createWebhookEvent({ provider, eventType, payload, emailId: emailId ?? undefined })

  // 2. Create detailed WebhookLog
  const webhookLog = await createWebhookLog({ provider, eventType, payload, emailId: emailId ?? undefined })

  if (!webhookLog) {
    // Couldn't write log — still return 200
    return successResponse({ received: true, processed: false })
  }

  // 3. Normalise and apply
  const event = normaliseWebhookPayload(provider, payload)
  event.emailId = emailId

  const applyResult = await applyWebhookEvent(event, webhookLog.id)

  return successResponse({ received: true, processed: applyResult.success })
}
