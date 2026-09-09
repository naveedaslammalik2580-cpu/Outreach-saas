import { prisma } from '@/lib/db/client'

const REFRESH_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000

export async function saveRefreshToken(userId: string, token: string): Promise<void> {
  const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_MS)
  await prisma.refreshToken.create({ data: { token, userId, expiresAt } })
}

export async function validateRefreshToken(
  token: string,
): Promise<{ userId: string; createdAt: Date } | null> {
  try {
    const record = await prisma.refreshToken.findUnique({ where: { token } })
    if (!record) return null
    if (record.expiresAt < new Date()) {
      await prisma.refreshToken.delete({ where: { token } })
      return null
    }
    // createdAt is returned so the caller can compare it with the user's
    // sessionsValidFrom and reject a token that predates a password reset.
    return { userId: record.userId, createdAt: record.createdAt }
  } catch (error) {
    console.error('[session:validateRefreshToken]', error)
    return null
  }
}

export async function deleteRefreshToken(token: string): Promise<void> {
  try {
    await prisma.refreshToken.delete({ where: { token } })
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
 * Whether a credential minted at `issuedAt` is still honoured for this user.
 *
 * `sessionsValidFrom` is stamped by a password reset. Anything issued strictly
 * before that instant is refused, which is what stops an access token or a
 * refresh row that predates the reset from continuing to work.
 *
 * The comparison is `<` rather than `<=` on purpose: a credential created in
 * the same millisecond as the reset is one the user obtained by signing in
 * again, and must keep working.
 */
export function isIssuedBeforeRevocation(
  issuedAt: Date | null | undefined,
  sessionsValidFrom: Date | null | undefined,
): boolean {
  if (!sessionsValidFrom) return false
  // A missing issue time cannot be proven current, so it is treated as stale.
  if (!issuedAt) return true
  return issuedAt.getTime() < sessionsValidFrom.getTime()
}

/**
 * Converts a JWT `iat` (whole seconds) into a Date.
 *
 * jsonwebtoken truncates to the second, so a token minted in the same second as
 * a reset would otherwise look older than it is. Rounding the second *up* keeps
 * a genuinely newer credential valid while still rejecting older ones.
 */
export function issuedAtFromClaim(iat: number | undefined): Date | null {
  if (typeof iat !== 'number' || !Number.isFinite(iat)) return null
  return new Date(iat * 1000 + 999)
}
