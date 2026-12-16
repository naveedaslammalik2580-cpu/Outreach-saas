/**
 * Click tracking by rewriting outbound links through our own redirect.
 *
 * Every http(s) link in an outreach HTML body is wrapped as
 *
 *     /api/track/click/<base64url({m: rfcMessageId, u: destination})>.<hmac>
 *
 * The destination travels inside the signed payload, so the redirect endpoint
 * can only ever send a visitor to a URL we ourselves put in an email — there
 * is no `?url=` parameter to abuse as an open redirect, and a forged or edited
 * token fails the HMAC check. Signing mirrors the open pixel
 * (`lib/email/openTracking.ts`): `TRACKING_SECRET`, or the refresh-token
 * secret under a distinct context string so the two token kinds cannot be
 * confused. With neither set, links go out unwrapped.
 *
 * Deliberately never rewritten:
 *   - `mailto:`, `tel:`, `sms:`, fragment (`#…`) and relative links;
 *   - unsubscribe links — opting out must never depend on a tracking hop;
 *   - links already pointing at our tracking routes.
 */
import crypto from 'crypto'

const CONTEXT = 'email-click:v1'
const MAC_LENGTH = 32
/** Longest destination we will wrap; longer URLs go out as written. */
const MAX_URL_LENGTH = 2048

function secret(): string | null {
  return process.env.TRACKING_SECRET?.trim() || process.env.JWT_REFRESH_SECRET?.trim() || null
}

function mac(key: string, payload: string): string {
  return crypto.createHmac('sha256', key).update(`${CONTEXT}:${payload}`).digest('base64url').slice(0, MAC_LENGTH)
}

/** A destination we may wrap and later redirect to, or null. */
function acceptableUrl(raw: string): string | null {
  if (!raw || raw.length > MAX_URL_LENGTH) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  // Credentials in a URL are a phishing shape; never carry them through.
  if (url.username || url.password) return null
  return url.toString()
}

/** The token for one link in one message, or null when it cannot be signed. */
export function clickTrackingToken(rfcMessageId: string, destination: string): string | null {
  const key = secret()
  const url = acceptableUrl(destination)
  if (!key || !rfcMessageId || !url) return null
  const payload = Buffer.from(JSON.stringify({ m: rfcMessageId, u: url }), 'utf8').toString('base64url')
  return `${payload}.${mac(key, payload)}`
}

export interface ClickTarget {
  rfcMessageId: string
  url: string
}

/** What a token was issued for, or null if the token is not genuine. */
export function verifyClickTrackingToken(token: string): ClickTarget | null {
  const key = secret()
  if (!key || typeof token !== 'string' || token.length > 4096) return null
  const dot = token.lastIndexOf('.')
  if (dot <= 0 || dot === token.length - 1) return null

  const payload = token.slice(0, dot)
  const expected = Buffer.from(mac(key, payload))
  const given = Buffer.from(token.slice(dot + 1))
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const { m, u } = parsed as { m?: unknown; u?: unknown }
  if (typeof m !== 'string' || !m || typeof u !== 'string') return null
  const url = acceptableUrl(u)
  if (!url) return null
  return { rfcMessageId: m, url }
}

/** Decode the entities an href attribute value may carry. */
function decodeHref(value: string): string {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .trim()
}

function isUntrackable(href: string, appBase: string): boolean {
  const lower = href.toLowerCase()
  if (!lower.startsWith('http://') && !lower.startsWith('https://')) return true
  if (lower.includes('/api/unsubscribe') || lower.includes('/api/track/')) return true
  if (appBase && lower.startsWith(`${appBase.toLowerCase()}/api/`)) return true
  return false
}

/**
 * Wrap every trackable `<a href>` in an HTML body. Returns the body unchanged
 * when tracking cannot be signed, so sending never depends on it.
 */
export function rewriteLinksForClickTracking(html: string, appUrl: string, rfcMessageId: string): string {
  if (!html || !secret() || !rfcMessageId) return html
  const base = appUrl.replace(/\/+$/, '')
  if (!base) return html

  return html.replace(
    /(<a\b[^>]*?\shref\s*=\s*)("([^"]*)"|'([^']*)')/gi,
    (match, prefix: string, _quoted: string, doubleQuoted?: string, singleQuoted?: string) => {
      const href = decodeHref(doubleQuoted ?? singleQuoted ?? '')
      if (isUntrackable(href, base)) return match
      const token = clickTrackingToken(rfcMessageId, href)
      if (!token) return match
      return `${prefix}"${base}/api/track/click/${token}"`
    },
  )
}
