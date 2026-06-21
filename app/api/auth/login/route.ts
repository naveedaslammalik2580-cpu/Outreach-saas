import { NextRequest, NextResponse } from 'next/server'
import { getUserByEmail } from '@/lib/db/users'
import { comparePassword } from '@/lib/auth/password'
import { generateAccessToken, generateRefreshToken } from '@/lib/auth/jwt'
import { saveRefreshToken } from '@/lib/auth/session'
import { consumeRateLimit } from '@/lib/security/rate-limiter'
import { applySecurityHeaders } from '@/lib/security/headers'

const REFRESH_TOKEN_MAX_AGE = 7 * 24 * 60 * 60

function getClientIp(request: NextRequest): string {
  return (
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    request.headers.get('x-real-ip') ??
    'unknown'
  )
}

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

    const accessToken = generateAccessToken({
      userId: user.id,
      workspaceId: user.workspaceId,
      email: user.email,
    })
    const refreshToken = generateRefreshToken({ userId: user.id })

    await saveRefreshToken(user.id, refreshToken)

    const response = NextResponse.json({
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        workspaceId: user.workspaceId,
        emailVerified: user.emailVerified,
      },
      accessToken,
    })

    response.cookies.set('refresh_token', refreshToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: REFRESH_TOKEN_MAX_AGE,
      path: '/',
    })

    response.cookies.set('access_token', accessToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: 15 * 60,
      path: '/',
    })

    return applySecurityHeaders(response)
  } catch (error) {
    console.error('[auth:login]', error)
    return applySecurityHeaders(
      NextResponse.json({ error: 'Internal server error' }, { status: 500 }),
    )
  }
}
