import { createHash, timingSafeEqual } from 'crypto'

/**
 * Bearer-secret check for the cron trigger endpoint.
 *
 * Fail-closed: when CRON_SECRET is unset or empty, nothing is authorized —
 * a missing env var must never turn the endpoint into an open job trigger.
 * Both sides are hashed before comparison so timingSafeEqual always sees
 * equal-length buffers and the comparison leaks neither length nor content.
 * The secret itself is never logged or returned.
 */
export function isCronAuthorized(
  authorizationHeader: string | null | undefined,
  secret: string | undefined = process.env.CRON_SECRET,
): boolean {
  if (!secret) return false
  if (!authorizationHeader) return false
  const match = /^Bearer (.+)$/.exec(authorizationHeader)
  if (!match) return false
  const presented = createHash('sha256').update(match[1]).digest()
  const expected = createHash('sha256').update(secret).digest()
  return timingSafeEqual(presented, expected)
}
