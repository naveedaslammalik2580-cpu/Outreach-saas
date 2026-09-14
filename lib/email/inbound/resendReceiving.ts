/**
 * Reads one received message back from Resend.
 *
 * Resend's `email.received` webhook is metadata only: `email_id`, addresses,
 * subject and the reply's own `message_id`. It carries **no headers and no
 * body**. The threading headers a reply is matched on — `In-Reply-To` and
 * `References` — and the text of the reply exist only on the Received Emails
 * API, `GET /emails/receiving/{id}`. Every real reply therefore has to be
 * fetched before it can be attributed; reading `data.headers` off the webhook
 * payload found nothing, which made every genuine reply look like it had no
 * threading headers at all.
 *
 * ── Why not the SDK client in providers/resend.ts ───────────────────────────
 *
 * `getResend()` asserts `EMAIL_DELIVERY_ENABLED`, because that client exists to
 * send. Reading a message someone already sent us delivers nothing, and gating
 * it on the send switch would silently drop every reply whenever outbound mail
 * is paused. This module performs a single read and nothing else.
 *
 * ── Which key ───────────────────────────────────────────────────────────────
 *
 * Resend API keys can be restricted to sending only, and a send-only key is
 * refused here with `restricted_api_key`. `RESEND_INBOUND_API_KEY` lets a
 * deployment keep its send-only key for outbound mail and grant read access
 * only to this path; when it is unset, `RESEND_API_KEY` is used.
 *
 * Never logs the key, a header value or any part of the message.
 */

/** Optional key with read access to received mail. */
export const RECEIVING_KEY_VAR = 'RESEND_INBOUND_API_KEY'

const RESEND_API_BASE = 'https://api.resend.com'
const TIMEOUT_MS = 10_000

export type ReceivedEmailFailure =
  | 'not-configured'
  | 'restricted-key'
  | 'not-found'
  | 'http-error'
  | 'network-error'

export type ReceivedEmailResult =
  | {
      ok: true
      /** Header names lowercased; values verbatim. */
      headers: Record<string, string>
      text: string | null
      html: string | null
    }
  | { ok: false; reason: ReceivedEmailFailure; status?: number }

export function receivingApiKey(): string | undefined {
  const dedicated = process.env[RECEIVING_KEY_VAR]?.trim()
  if (dedicated) return dedicated
  return process.env.RESEND_API_KEY?.trim() || undefined
}

/** Lowercases header names so lookups do not depend on the sender's casing. */
function normaliseHeaders(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'string') out[name.toLowerCase()] = value
    else if (Array.isArray(value)) out[name.toLowerCase()] = value.filter((v) => typeof v === 'string').join(' ')
  }
  return out
}

export async function fetchReceivedEmail(emailId: string): Promise<ReceivedEmailResult> {
  const key = receivingApiKey()
  if (!key) return { ok: false, reason: 'not-configured' }

  let response: Response
  try {
    response = await fetch(`${RESEND_API_BASE}/emails/receiving/${encodeURIComponent(emailId)}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch {
    return { ok: false, reason: 'network-error' }
  }

  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { name?: string } | null
    if (body?.name === 'restricted_api_key') return { ok: false, reason: 'restricted-key', status: response.status }
    if (response.status === 404) return { ok: false, reason: 'not-found', status: 404 }
    return { ok: false, reason: 'http-error', status: response.status }
  }

  const body = (await response.json().catch(() => null)) as
    | { headers?: unknown; text?: unknown; html?: unknown }
    | null
  if (!body) return { ok: false, reason: 'http-error', status: response.status }

  return {
    ok: true,
    headers: normaliseHeaders(body.headers),
    text: typeof body.text === 'string' ? body.text : null,
    html: typeof body.html === 'string' ? body.html : null,
  }
}
