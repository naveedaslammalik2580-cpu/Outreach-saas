import { prisma } from '@/lib/db/client'

const REFRESH_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000

export async function saveRefreshToken(userId: string, token: string): Promise<void> {
  const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_MS)
  await prisma.refreshToken.create({ data: { token, userId, expiresAt } })
}

export async function validateRefreshToken(token: string): Promise<{ userId: string } | null> {
  try {
    const record = await prisma.refreshToken.findUnique({ where: { token } })
    if (!record) return null
    if (record.expiresAt < new Date()) {
      await prisma.refreshToken.delete({ where: { token } })
      return null
    }
    return { userId: record.userId }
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
