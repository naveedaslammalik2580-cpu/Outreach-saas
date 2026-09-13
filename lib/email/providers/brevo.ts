import {
  EMAIL_DELIVERY_DISABLED_MESSAGE,
  isEmailDeliveryEnabled,
} from '@/lib/safety/controls'

export interface ProviderSendOptions {
  to: string
  from: string
  subject: string
  html: string
  text: string
  replyTo?: string
  /**
   * Stable key for one logical send.
   *
   * Only honoured by providers that actually implement idempotent requests.
   * Resend does (see providers/resend.ts); Brevo's transactional API has no
   * equivalent, so a Brevo send that ends uncertain must be reconciled through
   * message lookup rather than resent. Never assume the two behave alike.
   */
  idempotencyKey?: string
}

export interface ProviderSendResult {
  success: boolean
  providerMessageId?: string
  error?: string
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
    const fromMatch = opts.from.match(/^"?([^"<]+)"?\s*<([^>]+)>$/)
    const senderName = fromMatch ? fromMatch[1].trim() : opts.from
    const senderEmail = fromMatch ? fromMatch[2].trim() : opts.from

    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        sender: { name: senderName, email: senderEmail },
        to: [{ email: opts.to }],
        subject: opts.subject,
        htmlContent: opts.html,
        textContent: opts.text,
        ...(opts.replyTo && { replyTo: { email: opts.replyTo } }),
      }),
    })

    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { message?: string; code?: string }
      const message = body.message ?? `Brevo error ${response.status}`
      console.error('[brevo:sendViaBrevo]', response.status, message)
      return { success: false, error: message }
    }

    const data = (await response.json()) as { messageId?: string }
    return { success: true, providerMessageId: data.messageId }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Brevo send failed'
    console.error('[brevo:sendViaBrevo]', err)
    return { success: false, error: message }
  }
}
