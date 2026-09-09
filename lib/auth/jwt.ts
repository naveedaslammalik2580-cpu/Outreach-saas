import jwt from 'jsonwebtoken'

export type AccessTokenPayload = {
  userId: string
  workspaceId: string
  email: string
}

/**
 * A verified access token, including the `iat` claim jsonwebtoken adds.
 *
 * `iat` is what lets a request be compared against `User.sessionsValidFrom`, so
 * a token minted before a password reset stops working immediately rather than
 * lasting out its 15-minute lifetime.
 */
export type VerifiedAccessToken = AccessTokenPayload & { iat?: number }

export type RefreshTokenPayload = {
  userId: string
}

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
  return jwt.sign(payload, REFRESH_SECRET, { expiresIn: REFRESH_TOKEN_TTL })
}

export function verifyAccessToken(token: string): VerifiedAccessToken | null {
  try {
    return jwt.verify(token, ACCESS_SECRET) as VerifiedAccessToken
  } catch {
    return null
  }
}

export function verifyRefreshToken(token: string): RefreshTokenPayload | null {
  try {
    const decoded = jwt.verify(token, REFRESH_SECRET) as RefreshTokenPayload
    return decoded
  } catch {
    return null
  }
}
