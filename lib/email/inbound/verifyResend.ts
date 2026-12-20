import crypto from 'crypto'
import type { NextRequest } from 'next/server'
import { captureServerMessage } from '@/lib/observability/capture'

/**
 * Verifies a Resend (Svix) webhook signature.
 * Algorithm: HMAC-SHA256 of "{svix-id}.{svix-timestamp}.{rawBody}"
 * Key: base64-decoded secret (strip leading "whsec_").
 * Accepts if any of the space-separated "v1,<base64>" values in svix-signature matches.
 * Rejects timestamps older than 5 minutes (replay protection).
 *
 * Pass the secret explicitly so each route can use its own env var without coupling
 * this helper to a specific variable name.
 *
 * Dev bypass: when secret is undefined AND NODE_ENV === 'development', accepts
 * without verification so local testing works without a real signing secret.
 * In production a missing secret always rejects — never accept-all in prod.
 */
export function verifyResendWebhook(
  request: NextRequest,
  rawBody: string,
  secret: string | undefined,
): boolean {
  if (!secret) {
    if (process.env.NODE_ENV !== 'development') {
      captureServerMessage('No webhook secret configured in production — rejecting request', { area: 'webhook:verifyResend', provider: 'resend' })
      return false
    }
    // development only: accept without verification
    return true
  }

  const svixId = request.headers.get('svix-id')
  const svixTimestamp = request.headers.get('svix-timestamp')
  const svixSignature = request.headers.get('svix-signature')

  if (!svixId || !svixTimestamp || !svixSignature) return false

  const ts = parseInt(svixTimestamp, 10)
  if (isNaN(ts) || Math.abs(Date.now() / 1000 - ts) > 300) return false

  const keyRaw = secret.startsWith('whsec_') ? secret.slice(6) : secret
  let keyBytes: Buffer
  try {
    keyBytes = Buffer.from(keyRaw, 'base64')
  } catch {
    captureServerMessage('Failed to decode webhook secret', { area: 'webhook:verifyResend', provider: 'resend' })
    return false
  }

  const toSign = `${svixId}.${svixTimestamp}.${rawBody}`
  const expected = crypto.createHmac('sha256', keyBytes).update(toSign).digest('base64')

  return svixSignature.split(' ').some((sig) => {
    const [, val] = sig.split(',')
    if (!val) return false
    try {
      return crypto.timingSafeEqual(Buffer.from(val, 'base64'), Buffer.from(expected, 'base64'))
    } catch {
      return false
    }
  })
}
