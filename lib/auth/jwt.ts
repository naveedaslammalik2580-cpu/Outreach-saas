import crypto from 'crypto'
import jwt from 'jsonwebtoken'

export type AccessTokenPayload = {
  userId: string
  workspaceId: string
  email: string
  /**
   * Session generation this credential was minted under.
   *
   * Compared against `User.sessionVersion` on every authenticated request. An
   * integer is used rather than a timestamp because `iat` is only accurate to
   * the second: a token minted in the same second as a password reset is
   * indistinguishable by time, but trivially distinguishable by version.
   */
  sv: number
}

/** A verified access token. `iat`/`exp` are added by jsonwebtoken. */
export type VerifiedAccessToken = AccessTokenPayload & { iat?: number }

export type RefreshTokenPayload = {
  userId: string
  /** Session generation, mirroring the access token. */
  sv: number
}

export type VerifiedRefreshToken = RefreshTokenPayload & { iat?: number }

function requireSecret(name: string): string {
  const val = process.env[name]
  if (!val) {
    throw new Error(
      `[jwt] Required environment variable "${name}" is not set. ` +
      'Add it to your .env file before starting the server.',
    )
  }
  return val
}

const ACCESS_SECRET = requireSecret('JWT_ACCESS_SECRET')
const REFRESH_SECRET = requireSecret('JWT_REFRESH_SECRET')

// L-01: named constants so expiry changes propagate to all callers automatically
export const ACCESS_TOKEN_TTL = '15m'
export const REFRESH_TOKEN_TTL = '7d'
// Numeric seconds used when setting maxAge on httpOnly cookies
export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60
export const REFRESH_TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60

export function generateAccessToken(payload: AccessTokenPayload): string {
  return jwt.sign(payload, ACCESS_SECRET, { expiresIn: ACCESS_TOKEN_TTL })
}

export function generateRefreshToken(payload: RefreshTokenPayload): string {
  // A unique jti per token: without it, a rotation inside the same second
  // as the previous mint produces a byte-identical JWT (same payload, same
  // iat), whose hash collides with the consumed token's tombstone row.
  // Legacy tokens without a jti still verify; only new mints carry one.
  return jwt.sign(payload, REFRESH_SECRET, {
    expiresIn: REFRESH_TOKEN_TTL,
    jwtid: crypto.randomUUID(),
  })
}

export function verifyAccessToken(token: string): VerifiedAccessToken | null {
  try {
    const decoded = jwt.verify(token, ACCESS_SECRET) as VerifiedAccessToken
    // A token without a version claim predates versioning and is refused
    // outright — treating it as current would leave exactly the hole this
    // mechanism exists to close.
    if (!Number.isInteger(decoded?.sv)) return null
    return decoded
  } catch {
    return null
  }
}

export function verifyRefreshToken(token: string): VerifiedRefreshToken | null {
  try {
    const decoded = jwt.verify(token, REFRESH_SECRET) as VerifiedRefreshToken
    if (!Number.isInteger(decoded?.sv)) return null
    return decoded
  } catch {
    return null
  }
}
