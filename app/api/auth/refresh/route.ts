import { NextRequest, NextResponse } from 'next/server'
import { verifyRefreshToken, generateAccessToken, generateRefreshToken, ACCESS_TOKEN_TTL_SECONDS, REFRESH_TOKEN_TTL_SECONDS } from '@/lib/auth/jwt'
import { validateRefreshToken } from '@/lib/auth/session'
import { getUserById } from '@/lib/db/users'
import { prisma } from '@/lib/db/client'
import { applySecurityHeaders } from '@/lib/security/headers'
import { generateCsrfToken, setCsrfCookie } from '@/lib/security/csrf'

function clearAuthCookies(response: NextResponse): void {
  const base = { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax' as const, maxAge: 0, path: '/' }
  response.cookies.set('access_token', '', base)
  response.cookies.set('refresh_token', '', base)
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const rawToken = request.cookies.get('refresh_token')?.value
    if (!rawToken) {
      return applySecurityHeaders(
        NextResponse.json({ error: 'No refresh token' }, { status: 401 }),
      )
    }

    const jwtPayload = verifyRefreshToken(rawToken)
    if (!jwtPayload) {
      const res = NextResponse.json({ error: 'Invalid or expired refresh token' }, { status: 401 })
      clearAuthCookies(res)
      return applySecurityHeaders(res)
    }

    const dbRecord = await validateRefreshToken(rawToken)
    if (!dbRecord) {
      const res = NextResponse.json({ error: 'Invalid or expired refresh token' }, { status: 401 })
      clearAuthCookies(res)
      return applySecurityHeaders(res)
    }

    const user = await getUserById(dbRecord.userId)
    if (!user) {
      const res = NextResponse.json({ error: 'User not found' }, { status: 401 })
      clearAuthCookies(res)
      return applySecurityHeaders(res)
    }

    // ── Rotation: invalidate the consumed token, issue a fresh pair ──────────
    const accessToken = generateAccessToken({
      userId: user.id,
      workspaceId: user.workspaceId,
      email: user.email,
    })
    const newRefreshToken = generateRefreshToken({ userId: user.id })
    const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000)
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

    // M-03: apply security headers; also refresh the CSRF token so the client
    // always has a valid CSRF cookie after a token rotation.
    const response = NextResponse.json({ accessToken })
    response.cookies.set('access_token', accessToken, { ...cookieBase, maxAge: ACCESS_TOKEN_TTL_SECONDS })
    response.cookies.set('refresh_token', newRefreshToken, { ...cookieBase, maxAge: REFRESH_TOKEN_TTL_SECONDS })
    setCsrfCookie(response, generateCsrfToken())
    return applySecurityHeaders(response)
  } catch (error) {
    console.error('[auth:refresh]', error)
    return applySecurityHeaders(
      NextResponse.json({ error: 'Internal server error' }, { status: 500 }),
    )
  }
}
