import { NextRequest, NextResponse } from 'next/server'
import { getUserByEmail } from '@/lib/db/users'
import { createUser } from '@/lib/db/users'
import { createWorkspace } from '@/lib/db/workspaces'
import { hashPassword } from '@/lib/auth/password'
import { generateAccessToken, generateRefreshToken, ACCESS_TOKEN_TTL_SECONDS, REFRESH_TOKEN_TTL_SECONDS } from '@/lib/auth/jwt'
import { saveRefreshToken } from '@/lib/auth/session'
import { Role } from '@prisma/client'
import { consumeRateLimit } from '@/lib/security/rate-limiter'
import { applySecurityHeaders } from '@/lib/security/headers'
import { prisma } from '@/lib/db/client'
import { sendVerificationEmail, sendWelcomeEmail } from '@/lib/email/transactional'
import { generateCsrfToken, setCsrfCookie } from '@/lib/security/csrf'
import { validatePasswordComplexity } from '@/lib/auth/password-policy'
import { getClientIp } from '@/lib/utils/request'
import crypto from 'crypto'

function slugify(name: string): string {
  return name.toLowerCase().replace(/\s+/g, '-')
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

    // M-05: enforce shared password complexity policy
    const policy = validatePasswordComplexity(password)
    if (!policy.valid) {
      return applySecurityHeaders(
        NextResponse.json({ error: policy.message }, { status: 400 }),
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

    // A freshly created user is at whatever the column defaults to (0).
    const sessionVersion = user.sessionVersion
    const accessToken = generateAccessToken({
      userId: user.id,
      workspaceId: user.workspaceId,
      email: user.email,
      sv: sessionVersion,
    })
    const refreshToken = generateRefreshToken({ userId: user.id, sv: sessionVersion })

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

    try {
      await sendVerificationEmail({ to: user.email, verifyUrl: fullVerifyUrl, name: user.name })
      await sendWelcomeEmail({ to: user.email, name: user.name, workspaceName: workspace.name })
    } catch (emailErr) {
      console.error('[auth:register] email failed:', emailErr)
    }

    // C-06: include role so the client AuthContext can derive isAdmin correctly.
    // H-01: accessToken is set as an httpOnly cookie — omit from JSON body.
    const response = NextResponse.json(
      {
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          workspaceId: user.workspaceId,
          role: user.role,
          emailVerified: false,
        },
        verifyUrl,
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

    // H-09: set CSRF cookie so the client can begin sending x-csrf-token on mutations.
    setCsrfCookie(response, generateCsrfToken())

    return applySecurityHeaders(response)
  } catch (error) {
    console.error('[auth:register]', error)
    return applySecurityHeaders(
      NextResponse.json({ error: 'Internal server error' }, { status: 500 }),
    )
  }
}
