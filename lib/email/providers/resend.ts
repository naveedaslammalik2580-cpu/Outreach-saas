import { Resend } from 'resend'
import type { ProviderSendOptions, ProviderSendResult } from './brevo'
import {
  EMAIL_DELIVERY_DISABLED_MESSAGE,
  assertEmailDeliveryEnabled,
  isEmailDeliveryEnabled,
} from '@/lib/safety/controls'

export type { ProviderSendOptions, ProviderSendResult }

let _resend: Resend | null = null

export function getResend(): Resend {
  assertEmailDeliveryEnabled()
  const key = process.env.RESEND_API_KEY
  if (!key) throw new Error('RESEND_API_KEY is not configured')
  if (!_resend) _resend = new Resend(key)
  return _resend
}

export async function sendViaResend(opts: ProviderSendOptions): Promise<ProviderSendResult> {
  if (!isEmailDeliveryEnabled()) {
    return { success: false, error: EMAIL_DELIVERY_DISABLED_MESSAGE }
  }

  try {
    // The installed SDK (resend@6) takes idempotencyKey as a request option.
    // Replaying the same key returns the original message instead of sending a
    // second copy, which is what makes an uncertain outcome safe to reconcile.
    const { data, error } = await getResend().emails.send(
      {
        from: opts.from,
        to: opts.to,
        subject: opts.subject,
        html: opts.html,
        text: opts.text,
        ...(opts.replyTo && { reply_to: opts.replyTo }),
      },
      opts.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : undefined,
    )

    if (error) {
      console.error('[resend:sendViaResend]', error)
      return { success: false, error: error.message }
    }

    return { success: true, providerMessageId: data?.id }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Resend send failed'
    console.error('[resend:sendViaResend]', err)
    return { success: false, error: message }
  }
}
