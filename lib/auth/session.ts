import { prisma } from '@/lib/db/client'
import { hashAuthToken } from './tokenHash'

const REFRESH_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000

export async function saveRefreshToken(userId: string, token: string): Promise<void> {
  const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_MS)
  await prisma.refreshToken.create({ data: { token: hashAuthToken(token), userId, expiresAt } })
}

export async function validateRefreshToken(
  token: string,
): Promise<{ userId: string; createdAt: Date } | null> {
  try {
    const record = await prisma.refreshToken.findUnique({ where: { token: hashAuthToken(token) } })
    if (!record) return null
    if (record.expiresAt < new Date()) {
      await prisma.refreshToken.delete({ where: { token: hashAuthToken(token) } })
      return null
    }
    // createdAt is returned for diagnostics only. It is NOT how a revoked
    // credential is detected: the refresh route compares the token's `sv` claim
    // against `User.sessionVersion`, because a timestamp cannot distinguish a
    // credential minted in the same second as the reset meant to kill it. No
    // caller reads this field for an authorization decision.
    return { userId: record.userId, createdAt: record.createdAt }
  } catch (error) {
    console.error('[session:validateRefreshToken]', error)
    return null
  }
}

export async function deleteRefreshToken(token: string): Promise<void> {
  try {
    await prisma.refreshToken.delete({ where: { token: hashAuthToken(token) } })
  } catch (error) {
    console.error('[session:deleteRefreshToken]', error)
  }
}

export async function deleteAllUserTokens(userId: string): Promise<void> {
  try {
    await prisma.refreshToken.deleteMany({ where: { userId } })
  } catch (error) {
    console.error('[session:deleteAllUserTokens]', error)
  }
}

/**
 * Revokes every session for one user by advancing their session generation.
 *
 * Used by the password-reset flow inside its own transaction, and available for
 * an explicit "sign out everywhere". Deleting the refresh rows alone is not
 * enough — an already-issued access token would otherwise keep working until it
 * expired.
 */
export async function revokeAllSessions(userId: string): Promise<void> {
  await prisma.$transaction([
    prisma.user.update({
      where: { id: userId },
      data: { sessionVersion: { increment: 1 }, sessionsValidFrom: new Date() },
    }),
    prisma.refreshToken.deleteMany({ where: { userId } }),
  ])
}
