import crypto from 'crypto'
import { prisma } from '@/lib/db/client'
import { hashAuthToken } from './tokenHash'

const REFRESH_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000

/**
 * Stores a freshly minted refresh token as generation 0 of a new family.
 * Every rotation descended from this sign-in keeps the familyId, which is
 * what lets the refresh route recognise a replayed, already-rotated token
 * and revoke the whole lineage (see the reuse handling there).
 */
export async function saveRefreshToken(userId: string, token: string): Promise<void> {
  const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_MS)
  await prisma.refreshToken.create({
    data: {
      token: hashAuthToken(token),
      userId,
      expiresAt,
      familyId: crypto.randomUUID(),
      generation: 0,
    },
  })
}

export type RefreshTokenRecord = {
  userId: string
  createdAt: Date
  familyId: string | null
  generation: number
  /** Non-null once rotation has consumed this token (tombstone row). */
  revokedAt: Date | null
}

export async function validateRefreshToken(
  token: string,
): Promise<RefreshTokenRecord | null> {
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
    //
    // A consumed token is returned with revokedAt set rather than hidden:
    // the caller must distinguish "already rotated" (possible reuse) from
    // "never existed", and only it knows the grace-window policy.
    return {
      userId: record.userId,
      createdAt: record.createdAt,
      familyId: record.familyId,
      generation: record.generation,
      revokedAt: record.revokedAt,
    }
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

/**
 * The strong response to refresh-token reuse: a token that rotation already
 * consumed was presented again outside the race grace window, which means
 * either the legitimate client or whoever replayed it holds a stolen
 * credential — and there is no way to tell which copy is in legitimate
 * hands. The whole family dies, and the session generation advances so
 * every access token minted under it (including the current one, whoever
 * holds it) stops working at once. The user signs in again; a thief is
 * locked out with them.
 *
 * Rows minted before families existed have no familyId; reuse of one of
 * those revokes all of the user's refresh tokens instead, since the
 * lineage cannot be narrowed down. That case disappears as pre-family
 * tokens expire (7 days).
 */
export async function revokeRefreshFamily(
  userId: string,
  familyId: string | null,
): Promise<void> {
  await prisma.$transaction([
    prisma.user.update({
      where: { id: userId },
      data: { sessionVersion: { increment: 1 }, sessionsValidFrom: new Date() },
    }),
    prisma.refreshToken.deleteMany({
      where: familyId ? { userId, familyId } : { userId },
    }),
  ])
}
