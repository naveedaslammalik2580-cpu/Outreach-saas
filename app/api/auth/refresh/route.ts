import { NextRequest, NextResponse } from 'next/server'
import { verifyRefreshToken, generateAccessToken, generateRefreshToken, ACCESS_TOKEN_TTL_SECONDS, REFRESH_TOKEN_TTL_SECONDS } from '@/lib/auth/jwt'
import { validateRefreshToken, isIssuedBeforeRevocation } from '@/lib/auth/session'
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

    const newRefreshToken = generateRefreshToken({ userId: user.id })
    const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000)

    // ── Rotation, conditional on the session not having been revoked ─────────
    //
    // The whole rotation is one transaction and every step is conditional, so a
    // password reset running concurrently cannot be overtaken:
    //
    //   * deleteMany on the exact token returns 0 if the reset already removed
    //     it — the rotation aborts instead of minting a replacement;
    //   * sessionsValidFrom is re-read *inside* the transaction, so a reset that
    //     lands between the earlier read and this point is still caught.
    const rotated = await prisma.$transaction(async (tx) => {
      const consumed = await tx.refreshToken.deleteMany({ where: { token: rawToken } })
      if (consumed.count !== 1) return null

      const fresh = await tx.user.findUnique({
        where: { id: user.id },
        select: { sessionsValidFrom: true },
      })
      // The presented token predates a reset, so it may not seed a new session.
      if (isIssuedBeforeRevocation(dbRecord.createdAt, fresh?.sessionsValidFrom)) return null

      await tx.refreshToken.create({
        data: { token: newRefreshToken, userId: user.id, expiresAt },
      })
      return true
    })

    if (!rotated) {
      const res = NextResponse.json({ error: 'Invalid or expired refresh token' }, { status: 401 })
      clearAuthCookies(res)
      return applySecurityHeaders(res)
    }

    const accessToken = generateAccessToken({
      userId: user.id,
      workspaceId: user.workspaceId,
      email: user.email,
    })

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
