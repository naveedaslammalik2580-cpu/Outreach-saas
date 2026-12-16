import { NextRequest, NextResponse } from 'next/server'
import { verifyRefreshToken, generateAccessToken, generateRefreshToken, ACCESS_TOKEN_TTL_SECONDS, REFRESH_TOKEN_TTL_SECONDS } from '@/lib/auth/jwt'
import { validateRefreshToken } from '@/lib/auth/session'
import { getUserById } from '@/lib/db/users'
import { prisma } from '@/lib/db/client'
import { applySecurityHeaders } from '@/lib/security/headers'
import { generateCsrfToken, setCsrfCookie } from '@/lib/security/csrf'
import { hashAuthToken } from '@/lib/auth/tokenHash'

/**
 * Clears the auth pair.
 *
 * Used only where the presented credential is provably unusable — a bad
 * signature or an expired JWT. It is deliberately **not** used when a rotation
 * simply loses a race: see the `rotated` branch below.
 */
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
      // No row for a signature-valid token means either a genuine revocation or
      // — far more often — that a concurrent refresh already rotated it a
      // moment ago. Those are indistinguishable here, so the cookies are left
      // alone: a revoked session is already dead (every later call still 401s
      // and the layout sends the person to /login), whereas clearing during a
      // race destroys the perfectly good pair the winning request just set.
      return applySecurityHeaders(
        NextResponse.json({ error: 'Invalid or expired refresh token' }, { status: 401 }),
      )
    }

    const user = await getUserById(dbRecord.userId)
    if (!user) {
      const res = NextResponse.json({ error: 'User not found' }, { status: 401 })
      clearAuthCookies(res)
      return applySecurityHeaders(res)
    }

    // The presented credential must belong to the current session generation.
    // Checked here for a fast refusal and again inside the transaction below,
    // which is what actually closes the race with a concurrent reset.
    if (jwtPayload.sv !== user.sessionVersion) {
      const res = NextResponse.json({ error: 'Invalid or expired refresh token' }, { status: 401 })
      clearAuthCookies(res)
      return applySecurityHeaders(res)
    }

    const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000)

    // ── Rotation, conditional on the session not having been revoked ─────────
    //
    // The whole rotation is one transaction and every step is conditional, so a
    // password reset running concurrently cannot be overtaken:
    //
    //   * deleteMany on the exact token returns 0 if the reset already removed
    //     it — the rotation aborts instead of minting a replacement;
    //   * `sessionVersion` is re-read *inside* the transaction, so a reset that
    //     lands between the earlier read and this point is still caught. The
    //     integer generation is the authority here, not any timestamp.
    const rotated = await prisma.$transaction(async (tx) => {
      // Consuming the presented row is the lock: if a reset already deleted it,
      // or another refresh already rotated it, this removes nothing and the
      // rotation aborts instead of minting a replacement.
      const consumed = await tx.refreshToken.deleteMany({ where: { token: hashAuthToken(rawToken) } })
      if (consumed.count !== 1) return null

      // Re-read the generation *inside* the transaction, so a reset landing
      // between the earlier check and this point is still caught.
      const fresh = await tx.user.findUnique({
        where: { id: user.id },
        select: { sessionVersion: true },
      })
      if (!fresh || fresh.sessionVersion !== jwtPayload.sv) return null

      // The new pair carries the generation confirmed in this transaction.
      const rotatedRefresh = generateRefreshToken({ userId: user.id, sv: fresh.sessionVersion })
      await tx.refreshToken.create({
        data: { token: hashAuthToken(rotatedRefresh), userId: user.id, expiresAt },
      })
      return { refreshToken: rotatedRefresh, sessionVersion: fresh.sessionVersion }
    })

    if (!rotated) {
      // The rotation aborted: this exact row was consumed between the read
      // above and the transaction. Two requests refreshing at once is ordinary
      // — React's development double-invoke does it on every mount, and a
      // dashboard firing several API calls in parallel does it in production —
      // and exactly one of them must lose.
      //
      // The loser used to call `clearAuthCookies`, which wiped the brand-new
      // pair the winner had just issued. The session died a few hundred
      // milliseconds after being successfully renewed, which is why a reload
      // after the access token expired still ended at the login form.
      //
      // Losing a race is not evidence of an invalid session, so the cookies are
      // left exactly as the winner set them and this caller simply retries.
      return applySecurityHeaders(
        NextResponse.json({ error: 'Refresh already in progress' }, { status: 409 }),
      )
    }

    const accessToken = generateAccessToken({
      userId: user.id,
      workspaceId: user.workspaceId,
      email: user.email,
      sv: rotated.sessionVersion,
    })
    const newRefreshToken = rotated.refreshToken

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
