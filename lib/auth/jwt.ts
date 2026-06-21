import jwt from 'jsonwebtoken'

export type AccessTokenPayload = {
  userId: string
  workspaceId: string
  email: string
}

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

export function generateAccessToken(payload: AccessTokenPayload): string {
  return jwt.sign(payload, ACCESS_SECRET, { expiresIn: '15m' })
}

export function generateRefreshToken(payload: RefreshTokenPayload): string {
  return jwt.sign(payload, REFRESH_SECRET, { expiresIn: '7d' })
}

export function verifyAccessToken(token: string): AccessTokenPayload | null {
  try {
    const decoded = jwt.verify(token, ACCESS_SECRET) as AccessTokenPayload
    return decoded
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
