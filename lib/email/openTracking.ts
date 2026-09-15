/**
 * Open tracking by our own pixel.
 *
 * Opens used to come only from provider webhooks: Brevo's `opened` events, and
 * Resend's `email.opened` — which Resend only emits when open tracking is
 * switched on for the domain *and* the webhook is configured. Production had
 * recorded no open on any Resend-sent email. A pixel of our own records opens
 * whichever provider delivered the message.
 *
 * The URL carries a signed token, not a database id:
 *
 *     /api/track/open/<base64url(rfcMessageId)>.<hmac>
 *
 * - `rfcMessageId` is random, unique and already present in the email's own
 *   headers, so the token reveals nothing the recipient does not already hold,
 *   and nothing that maps to an internal id.
 * - The HMAC means a URL cannot be forged or enumerated to mark other emails
 *   opened. Verification is constant-time.
 *
 * Signed with `TRACKING_SECRET`, or — with a distinct context string, so the
 * two uses cannot be confused — the refresh-token secret every deployment
 * already has. With neither set, no pixel is added.
 */
import crypto from 'crypto'

const CONTEXT = 'email-open-pixel:v1'
const MAC_LENGTH = 32

function secret(): string | null {
  return process.env.TRACKING_SECRET?.trim() || process.env.JWT_REFRESH_SECRET?.trim() || null
}

function mac(key: string, rfcMessageId: string): string {
  return crypto.createHmac('sha256', key).update(`${CONTEXT}:${rfcMessageId}`).digest('base64url').slice(0, MAC_LENGTH)
}

/** The token for one message, or null when tracking cannot be signed. */
export function openTrackingToken(rfcMessageId: string): string | null {
  const key = secret()
  if (!key || !rfcMessageId) return null
  return `${Buffer.from(rfcMessageId, 'utf8').toString('base64url')}.${mac(key, rfcMessageId)}`
}

/** The message a token was issued for, or null if the token is not genuine. */
export function verifyOpenTrackingToken(token: string): string | null {
  const key = secret()
  if (!key || typeof token !== 'string' || token.length > 512) return null
  const dot = token.indexOf('.')
  if (dot <= 0 || dot === token.length - 1) return null

  let rfcMessageId: string
  try {
    rfcMessageId = Buffer.from(token.slice(0, dot), 'base64url').toString('utf8')
  } catch {
    return null
  }
  if (!rfcMessageId) return null

  const expected = Buffer.from(mac(key, rfcMessageId))
  const given = Buffer.from(token.slice(dot + 1))
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null
  return rfcMessageId
}

/**
 * The `<img>` to append to an outbound HTML body, or '' when tracking is off.
 *
 * 1×1, no alt text (screen readers skip it) and no layout impact. Deliberately
 * not `display:none`: some clients do not fetch hidden images at all.
 */
export function openPixelHtml(appUrl: string, rfcMessageId: string): string {
  const token = openTrackingToken(rfcMessageId)
  if (!token) return ''
  const base = appUrl.replace(/\/+$/, '')
  return `<img src="${base}/api/track/open/${token}" width="1" height="1" alt="" ` +
    'style="display:block;width:1px;height:1px;border:0;margin:0;padding:0;opacity:0" />'
}

/** A 1×1 fully transparent GIF. */
export const TRANSPARENT_GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')
