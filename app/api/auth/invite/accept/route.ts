import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { hashPassword } from '@/lib/auth/password'
import { validatePasswordComplexity } from '@/lib/auth/password-policy'
import {
  generateAccessToken,
  generateRefreshToken,
  ACCESS_TOKEN_TTL_SECONDS,
  REFRESH_TOKEN_TTL_SECONDS,
} from '@/lib/auth/jwt'
import { acceptInvite, InviteError } from '@/lib/db/invites'
import { consumeRateLimit } from '@/lib/security/rate-limiter'
import { applySecurityHeaders } from '@/lib/security/headers'
import { generateCsrfToken, setCsrfCookie } from '@/lib/security/csrf'
import { getClientIp } from '@/lib/api/request'
import { sanitiseString } from '@/lib/security/sanitiser'

/**
 * Accepts a workspace invite. The invitee sets their own name and password;
 * the account is created for exactly the invited email, in the invited
 * workspace, with the invited role and brands. On success they are signed in
 * immediately, with the same cookie session registration issues.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const rl = await consumeRateLimit('auth', getClientIp(request))
    if (!rl.allowed) {
      const res = NextResponse.json({ error: 'Too many requests' }, { status: 429 })
      res.headers.set('Retry-After', String(Math.ceil(rl.msBeforeNext / 1000)))
      return applySecurityHeaders(res)
    }

    const body = (await request.json()) as {
      token?: string
      name?: string
      password?: string
    }
    const token = body.token ?? ''
    const name = sanitiseString(body.name ?? '')
    const password = body.password ?? ''

    if (!token) {
      return applySecurityHeaders(
        NextResponse.json({ error: 'This invite link is invalid or has expired' }, { status: 400 }),
      )
    }
    if (name.length < 2) {
      return applySecurityHeaders(
        NextResponse.json({ error: 'Enter your name' }, { status: 400 }),
      )
    }
    const policy = validatePasswordComplexity(password)
    if (!policy.valid) {
      return applySecurityHeaders(
        NextResponse.json({ error: policy.message }, { status: 400 }),
      )
    }

    // Minted before the transaction so the refresh row commits with the
    // account, exactly like registration: a usable session or no account.
    const userId = crypto.randomUUID()
    const refreshToken = generateRefreshToken({ userId, sv: 0 })
    const passwordHash = await hashPassword(password)

    const { user } = await acceptInvite({
      token,
      name,
      passwordHash,
      userId,
      refreshToken,
      refreshTokenExpiry: new Date(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000),
    })

    const accessToken = generateAccessToken({
      userId: user.id,
      workspaceId: user.workspaceId,
      email: user.email,
      sv: user.sessionVersion,
    })

    const response = NextResponse.json(
      {
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          workspaceId: user.workspaceId,
          role: user.role,
          emailVerified: true,
        },
      },
      { status: 201 },
    )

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
    setCsrfCookie(response, generateCsrfToken())
    return applySecurityHeaders(response)
  } catch (error) {
    if (error instanceof InviteError) {
      return applySecurityHeaders(
        NextResponse.json({ error: error.message }, { status: error.status }),
      )
    }
    console.error('[auth:invite:accept]', error)
    return applySecurityHeaders(
      NextResponse.json({ error: 'Internal server error' }, { status: 500 }),
    )
  }
}
