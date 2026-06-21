import { NextRequest, NextResponse } from 'next/server'
import { getUserByEmail } from '@/lib/db/users'
import { createUser } from '@/lib/db/users'
import { createWorkspace } from '@/lib/db/workspaces'
import { hashPassword } from '@/lib/auth/password'
import { generateAccessToken, generateRefreshToken } from '@/lib/auth/jwt'
import { saveRefreshToken } from '@/lib/auth/session'
import { Role } from '@prisma/client'
import { consumeRateLimit } from '@/lib/security/rate-limiter'
import { applySecurityHeaders } from '@/lib/security/headers'
import { prisma } from '@/lib/db/client'
import { sendVerificationEmail, sendWelcomeEmail } from '@/lib/email/transactional'
import crypto from 'crypto'

const REFRESH_TOKEN_MAX_AGE = 7 * 24 * 60 * 60

function slugify(name: string): string {
  return name.toLowerCase().replace(/\s+/g, '-')
}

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
      name?: string
      email?: string
      password?: string
      workspaceName?: string
    }

    const { name, email, password, workspaceName } = body
    if (!name || !email || !password || !workspaceName) {
      return applySecurityHeaders(
        NextResponse.json(
          { error: 'name, email, password, and workspaceName are required' },
          { status: 400 },
        ),
      )
    }

    const existing = await getUserByEmail(email)
    if (existing) {
      return applySecurityHeaders(
        NextResponse.json({ error: 'Email already registered' }, { status: 409 }),
      )
    }

    const passwordHash = await hashPassword(password)
    const slug = slugify(workspaceName)

    const workspace = await createWorkspace({ name: workspaceName, slug })
    if (!workspace) {
      return applySecurityHeaders(
        NextResponse.json({ error: 'Failed to create workspace' }, { status: 500 }),
      )
    }

    const user = await createUser({
      email,
      name,
      passwordHash,
      role: Role.ADMIN,
      workspaceId: workspace.id,
    })
    if (!user) {
      return applySecurityHeaders(
        NextResponse.json({ error: 'Failed to create user' }, { status: 500 }),
      )
    }

    const accessToken = generateAccessToken({
      userId: user.id,
      workspaceId: user.workspaceId,
      email: user.email,
    })
    const refreshToken = generateRefreshToken({ userId: user.id })

    await saveRefreshToken(user.id, refreshToken)

    const verifyToken = crypto.randomBytes(32).toString('hex')
    const verifyTokenExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000)
    await prisma.user.update({
      where: { id: user.id },
      data: { verifyToken, verifyTokenExpiry },
    })
    const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000'
    const verifyUrl = `/verify-email?token=${verifyToken}`
    const fullVerifyUrl = appUrl + verifyUrl
    console.log('Verify URL:', fullVerifyUrl)

    try {
      await sendVerificationEmail({ to: user.email, verifyUrl: fullVerifyUrl, name: user.name })
      await sendWelcomeEmail({ to: user.email, name: user.name, workspaceName: workspace.name })
    } catch (emailErr) {
      console.error('[auth:register] email failed:', emailErr)
    }

    const response = NextResponse.json(
      {
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          workspaceId: user.workspaceId,
          emailVerified: false,
        },
        accessToken,
        verifyUrl,
      },
      { status: 201 },
    )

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
    console.error('[auth:register]', error)
    return applySecurityHeaders(
      NextResponse.json({ error: 'Internal server error' }, { status: 500 }),
    )
  }
}
