import { Resend } from 'resend'
import type { ProviderSendOptions, ProviderSendResult } from './brevo'
import {
  EMAIL_DELIVERY_DISABLED_MESSAGE,
  assertEmailDeliveryEnabled,
  isEmailDeliveryEnabled,
} from '@/lib/safety/controls'
import { formatMessageIdHeader } from '@/lib/email/messageId'
import {
  isAmbiguousProviderError,
  isAmbiguousProviderStatus,
  providerTimeoutSignal,
} from '@/lib/email/providerAmbiguity'
import { listUnsubscribeHeaders } from '@/lib/email/listUnsubscribe'
import { captureServerError, captureServerMessage } from '@/lib/observability/capture'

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
      {
        ...(opts.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : {}),
        // The SDK has no timeout option of its own, but its request builder
        // spreads these options into the fetch init, so an AbortSignal here
        // reaches the wire and caps the call well below the worker lease.
        // Pinned by tests/unit/medium-batch-2-send.test.ts: if an SDK upgrade
        // stops forwarding it, that test fails instead of the timeout
        // silently disappearing.
        signal: providerTimeoutSignal(),
      } as { idempotencyKey?: string; signal: AbortSignal },
    )

    if (error) {
      captureServerError(error, { area: 'resend:send', provider: 'resend' })
      // The SDK reports a request that never got a response (network error,
      // or our timeout aborting it) as an error with no status code; that is
      // a case where Resend may have accepted the message. A 5xx/408 answer
      // likewise does not prove non-acceptance. Only a definite 4xx is a
      // stated rejection that may fail over.
      const statusCode = (error as { statusCode?: number | null }).statusCode
      const ambiguous =
        statusCode === null ||
        statusCode === undefined ||
        isAmbiguousProviderStatus(statusCode)
      return { success: false, error: error.message, ...(ambiguous ? { ambiguous: true } : {}) }
    }

    if (!data?.id) {
      // Success with no message id (including a malformed success body the
      // SDK could not parse into one): Resend very likely accepted it.
      // Uncertain, never resent through Brevo.
      captureServerMessage('Resend success response without an id', { area: 'resend:send', provider: 'resend' })
      return {
        success: false,
        error: 'Resend returned a success response that could not be verified',
        ambiguous: true,
      }
    }

    return { success: true, providerMessageId: data.id }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Resend send failed'
    captureServerError(err, { area: 'resend:send', provider: 'resend' })
    return { success: false, error: message, ambiguous: isAmbiguousProviderError(err) }
  }
}
