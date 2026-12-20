import {
  EMAIL_DELIVERY_DISABLED_MESSAGE,
  isEmailDeliveryEnabled,
} from '@/lib/safety/controls'
import { formatMessageIdHeader } from '@/lib/email/messageId'
import { parseFromHeader } from '@/lib/email/fromAddress'
import {
  isAmbiguousProviderError,
  isAmbiguousProviderStatus,
  providerTimeoutSignal,
} from '@/lib/email/providerAmbiguity'
import { listUnsubscribeHeaders } from '@/lib/email/listUnsubscribe'
import { captureServerError, captureServerMessage } from '@/lib/observability/capture'

export interface ProviderSendOptions {
  to: string
  from: string
  subject: string
  html: string
  text: string
  replyTo?: string
  /**
   * The RFC `Message-ID` this logical send must carry, bare (no angle
   * brackets).
   *
   * Minted once by the dispatch layer and handed to whichever provider actually
   * sends, so a Brevo failure followed by a Resend retry still produces one
   * identity for one logical message. Adapters must set it as a header and must
   * never generate one of their own — two adapters inventing separate ids is the
   * situation this field exists to prevent.
   */
  rfcMessageId?: string
  /**
   * Stable key for one logical send.
   *
   * Only honoured by providers that actually implement idempotent requests.
   * Resend does (see providers/resend.ts); Brevo's transactional API has no
   * equivalent, so a Brevo send that ends uncertain must be reconciled through
   * message lookup rather than resent. Never assume the two behave alike.
   */
  idempotencyKey?: string
  /**
   * The token behind this message's `List-Unsubscribe` headers.
   *
   * Header-only: it never appears in the body, which carries no unsubscribe
   * link of its own. Adapters turn it into headers via `listUnsubscribeHeaders`
   * and emit nothing when it is absent.
   */
  unsubscribeToken?: string
}

export interface ProviderSendResult {
  success: boolean
  providerMessageId?: string
  error?: string
  /**
   * The call failed without a definite answer (timeout, dropped connection), so
   * the provider may have accepted the message. Never retried elsewhere.
   */
  ambiguous?: boolean
}

function getApiKey(): string {
  const key = process.env.BREVO_API_KEY
  if (!key) throw new Error('BREVO_API_KEY is not configured')
  return key
}

export async function sendViaBrevo(opts: ProviderSendOptions): Promise<ProviderSendResult> {
  if (!isEmailDeliveryEnabled()) {
    return { success: false, error: EMAIL_DELIVERY_DISABLED_MESSAGE }
  }

  try {
    const apiKey = getApiKey()

    // Parse "Display Name <email>" format
    const messageIdHeader = formatMessageIdHeader(opts.rfcMessageId ?? '')

    // A sender with no display name is sent with no `name` field at all. It
    // used to fall back to the whole From header, so an address-only sender
    // went out as `amir@… <amir@…>`.
    const { name: senderName, email: senderEmail } = parseFromHeader(opts.from)

    // One `headers` object for the message: Brevo takes a single map, so the
    // Message-Id and the List-Unsubscribe pair have to be merged rather than
    // set independently. Omitted entirely when there is nothing to put in it.
    const headers = {
      ...(messageIdHeader ? { 'Message-Id': messageIdHeader } : {}),
      ...(listUnsubscribeHeaders(opts.unsubscribeToken) ?? {}),
    }

    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      signal: providerTimeoutSignal(),
      headers: {
        'api-key': apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        sender: senderName ? { name: senderName, email: senderEmail } : { email: senderEmail },
        to: [{ email: opts.to }],
        subject: opts.subject,
        htmlContent: opts.html,
        textContent: opts.text,
        ...(opts.replyTo && { replyTo: { email: opts.replyTo } }),
        // Brevo's transactional API passes `headers` through to the message.
        // Setting `Message-Id` ourselves means the value a reply carries in
        // `In-Reply-To` is one we chose and stored, rather than whatever the
        // provider happened to generate.
        ...(Object.keys(headers).length > 0 && { headers }),
      }),
    })

    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { message?: string; code?: string }
      const message = body.message ?? `Brevo error ${response.status}`
      captureServerMessage(message, { area: 'brevo:send', provider: 'brevo', status: response.status })
      // 5xx/408 do not prove Brevo rejected the message — it may already be
      // queued. Uncertain, and never failed over to Resend. A definite 4xx
      // is a stated rejection and may fail over.
      return {
        success: false,
        error: message,
        ...(isAmbiguousProviderStatus(response.status) ? { ambiguous: true } : {}),
      }
    }

    // A 2xx we cannot parse, or one without a message id, is not a clean
    // success we can record — but Brevo said success, so the message was
    // very likely accepted. Uncertain; resending elsewhere could duplicate.
    const data = (await response.json().catch(() => null)) as { messageId?: string } | null
    if (!data?.messageId) {
      captureServerMessage('Brevo success response without a messageId', { area: 'brevo:send', provider: 'brevo', status: response.status })
      return {
        success: false,
        error: 'Brevo returned a success response that could not be verified',
        ambiguous: true,
      }
    }
    return { success: true, providerMessageId: data.messageId }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Brevo send failed'
    captureServerError(err, { area: 'brevo:send', provider: 'brevo' })
    // No response from Brevo: the message may have gone out.
    return { success: false, error: message, ambiguous: isAmbiguousProviderError(err) }
  }
}
