import { NextRequest, NextResponse } from 'next/server'
import { getUserByEmail } from '@/lib/db/users'
import { comparePassword } from '@/lib/auth/password'
import { generateAccessToken, generateRefreshToken, ACCESS_TOKEN_TTL_SECONDS, REFRESH_TOKEN_TTL_SECONDS } from '@/lib/auth/jwt'
import { saveRefreshToken } from '@/lib/auth/session'
import { consumeRateLimit } from '@/lib/security/rate-limiter'
import { applySecurityHeaders } from '@/lib/security/headers'
import { generateCsrfToken, setCsrfCookie } from '@/lib/security/csrf'
import { getClientIp } from '@/lib/utils/request'

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const ip = getClientIp(request)
    const rl = await consumeRateLimit('auth', ip)
    if (!rl.allowed) {
      const retryAfter = Math.ceil(rl.msBeforeNext / 1000)
      const res = NextResponse.json({ error: 'Too many requests' }, { status: 429 })
      res.headers.set('Retry-After', String(retryAfter))
      return applySecurityHeaders(res)
    }

    const body = (await request.json()) as {
      email?: string
      password?: string
    }

    const { email, password } = body
    if (!email || !password) {
      return applySecurityHeaders(
        NextResponse.json({ error: 'email and password are required' }, { status: 400 }),
      )
    }

    const user = await getUserByEmail(email)
    if (!user) {
      return applySecurityHeaders(
        NextResponse.json({ error: 'Invalid credentials' }, { status: 401 }),
      )
    }

    const valid = await comparePassword(password, user.passwordHash)
    if (!valid) {
      return applySecurityHeaders(
        NextResponse.json({ error: 'Invalid credentials' }, { status: 401 }),
      )
    }

    // The version stamped here is the one read in the *same* row read as the
    // password hash we just verified, so the two are consistent with each other.
    //
    // That is what makes a racing password reset harmless: if the reset commits
    // after this read, it increments the stored version, and the credential
    // minted here still carries the old one — so it is rejected on its very
    // first authenticated request rather than becoming a usable session built
    // from a password that has since been changed.
    const sessionVersion = user.sessionVersion
    const accessToken = generateAccessToken({
      userId: user.id,
      workspaceId: user.workspaceId,
      email: user.email,
      sv: sessionVersion,
    })
    const refreshToken = generateRefreshToken({ userId: user.id, sv: sessionVersion })

    await saveRefreshToken(user.id, refreshToken)

    // C-06: include role so the client AuthContext can derive isAdmin correctly.
    // H-01: accessToken is set as an httpOnly cookie below — do NOT return it
    //       in the JSON body to prevent capture by response-logging proxies.
    const response = NextResponse.json({
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        workspaceId: user.workspaceId,
        role: user.role,
        emailVerified: user.emailVerified,
      },
    })

    response.cookies.set('refresh_token', refreshToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: REFRESH_TOKEN_TTL_SECONDS,
      path: '/',
    })

    response.cookies.set('access_token', accessToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: ACCESS_TOKEN_TTL_SECONDS,
      path: '/',
    })

    // H-09: set a CSRF token cookie on login so the client can send it back
    // as a header on mutating requests (double-submit cookie pattern).
    setCsrfCookie(response, generateCsrfToken())

    return applySecurityHeaders(response)
  } catch (error) {
    console.error('[auth:login]', error)
    return applySecurityHeaders(
      NextResponse.json({ error: 'Internal server error' }, { status: 500 }),
    )
  }
}
