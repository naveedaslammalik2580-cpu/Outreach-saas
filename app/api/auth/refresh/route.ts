import { NextRequest, NextResponse } from 'next/server'
import { verifyRefreshToken, generateAccessToken, generateRefreshToken } from '@/lib/auth/jwt'
import { validateRefreshToken } from '@/lib/auth/session'
import { getUserById } from '@/lib/db/users'
import { prisma } from '@/lib/db/client'

const REFRESH_TOKEN_MAX_AGE = 7 * 24 * 60 * 60

function clearAuthCookies(response: NextResponse): void {
  const base = { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax' as const, maxAge: 0, path: '/' }
  response.cookies.set('access_token', '', base)
  response.cookies.set('refresh_token', '', base)
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const rawToken = request.cookies.get('refresh_token')?.value
    if (!rawToken) {
      return NextResponse.json({ error: 'No refresh token' }, { status: 401 })
    }

    const jwtPayload = verifyRefreshToken(rawToken)
    if (!jwtPayload) {
      const res = NextResponse.json({ error: 'Invalid or expired refresh token' }, { status: 401 })
      clearAuthCookies(res)
      return res
    }

    const dbRecord = await validateRefreshToken(rawToken)
    if (!dbRecord) {
      // Token absent from DB — possible reuse attempt. Clear cookies so client re-authenticates.
      const res = NextResponse.json({ error: 'Invalid or expired refresh token' }, { status: 401 })
      clearAuthCookies(res)
      return res
    }

    const user = await getUserById(dbRecord.userId)
    if (!user) {
      const res = NextResponse.json({ error: 'User not found' }, { status: 401 })
      clearAuthCookies(res)
      return res
    }

    // ── Rotation: invalidate the consumed token, issue a fresh pair ──────────
    // Generate tokens first (pure CPU), then atomically swap in the DB so a
    // mid-rotation crash can't leave the user with no valid token.
    const accessToken = generateAccessToken({
      userId: user.id,
      workspaceId: user.workspaceId,
      email: user.email,
    })
    const newRefreshToken = generateRefreshToken({ userId: user.id })
    const expiresAt = new Date(Date.now() + REFRESH_TOKEN_MAX_AGE * 1000)
    await prisma.$transaction([
      prisma.refreshToken.delete({ where: { token: rawToken } }),
      prisma.refreshToken.create({ data: { token: newRefreshToken, userId: user.id, expiresAt } }),
    ])

    const cookieBase = {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax' as const,
      path: '/',
    }

    const response = NextResponse.json({ accessToken })
    response.cookies.set('access_token', accessToken, { ...cookieBase, maxAge: 15 * 60 })
    response.cookies.set('refresh_token', newRefreshToken, { ...cookieBase, maxAge: REFRESH_TOKEN_MAX_AGE })
    return response
  } catch (error) {
    console.error('[auth:refresh]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
