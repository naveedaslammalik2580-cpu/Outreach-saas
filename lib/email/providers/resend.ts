import { Resend } from 'resend'
import type { ProviderSendOptions, ProviderSendResult } from './brevo'
import {
  EMAIL_DELIVERY_DISABLED_MESSAGE,
  assertEmailDeliveryEnabled,
  isEmailDeliveryEnabled,
} from '@/lib/safety/controls'
import { formatMessageIdHeader } from '@/lib/email/messageId'
import { isAmbiguousProviderError } from '@/lib/email/providerAmbiguity'
import { listUnsubscribeHeaders } from '@/lib/email/listUnsubscribe'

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
    // The installed SDK (resend@6) exposes `headers` on the send options as
    // "Custom headers to add to the email", which is how our own Message-ID gets
    // onto the wire. This is the change that makes Resend replies resolvable at
    // all: Resend's API returns its own UUID, which never appears in a reply's
    // `In-Reply-To`, so before this there was nothing to match a Resend-sent
    // conversation on.
    const messageIdHeader = formatMessageIdHeader(opts.rfcMessageId ?? '')

    // Merged into one map for the same reason as Brevo: the SDK takes a single
    // `headers` object, so setting them separately would drop one.
    const headers = {
      ...(messageIdHeader ? { 'Message-ID': messageIdHeader } : {}),
      ...(listUnsubscribeHeaders(opts.unsubscribeToken) ?? {}),
    }

    const { data, error } = await getResend().emails.send(
      {
        from: opts.from,
        to: opts.to,
        subject: opts.subject,
        html: opts.html,
        text: opts.text,
        // camelCase. The SDK builds the API request from named fields
        // (`reply_to: email.replyTo`), so a snake_case key here is silently
        // dropped — and a conditional spread escapes TypeScript's excess-property
        // check, so nothing flags it. See tests/unit/provider-send-payload.test.ts.
        ...(opts.replyTo && { replyTo: opts.replyTo }),
        ...(Object.keys(headers).length > 0 && { headers }),
      },
      opts.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : undefined,
    )

    if (error) {
      console.error('[resend:sendViaResend]', error)
      // The SDK reports a request that never got a response as an error with no
      // status code; that is the case where Resend may have accepted it.
      const statusCode = (error as { statusCode?: number | null }).statusCode
      return { success: false, error: error.message, ambiguous: statusCode === null }
    }

    return { success: true, providerMessageId: data?.id }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Resend send failed'
    console.error('[resend:sendViaResend]', err)
    return { success: false, error: message, ambiguous: isAmbiguousProviderError(err) }
  }
}
