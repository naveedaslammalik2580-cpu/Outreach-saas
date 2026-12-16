import { NextRequest, NextResponse } from 'next/server'
import { hashPassword } from '@/lib/auth/password'
import {
  generateAccessToken,
  generateRefreshToken,
  ACCESS_TOKEN_TTL_SECONDS,
  REFRESH_TOKEN_TTL_SECONDS,
} from '@/lib/auth/jwt'
import { consumeRateLimit } from '@/lib/security/rate-limiter'
import { applySecurityHeaders } from '@/lib/security/headers'
import {
  registerWorkspaceOwner,
  type RegistrationFailure,
} from '@/lib/db/registration'
import { sendVerificationEmail, sendWelcomeEmail } from '@/lib/email/transactional'
import { appBaseUrl } from '@/lib/config/appUrl'
import { generateCsrfToken, setCsrfCookie } from '@/lib/security/csrf'
import { validatePasswordComplexity } from '@/lib/auth/password-policy'
import { getClientIp } from '@/lib/api/request'
import crypto from 'crypto'
import { hashAuthToken } from '@/lib/auth/tokenHash'

/**
 * How a registration failure is reported.
 *
 * Each case gets a status the client can act on and a message that says something
 * true without describing the internals. The previous handler answered
 * `500 "Failed to create workspace"` for every one of these, including the Phase 0
 * capability guard being off — which is what made the live failure impossible to
 * diagnose from the browser.
 *
 * `UNAVAILABLE` is a 503 rather than a 500: the database is deliberately switched
 * off by a capability flag, so the request may well succeed later and a client is
 * right to treat it as transient.
 */
const FAILURE_RESPONSES: Record<RegistrationFailure, { status: number; error: string }> = {
  EMAIL_TAKEN: { status: 409, error: 'Email already registered' },
  WORKSPACE_NAME_TAKEN: {
    status: 409,
    error: 'That workspace name is already taken. Choose a different one.',
  },
  WORKSPACE_NAME_INVALID: {
    status: 400,
    error: 'Workspace name must contain at least one letter or number',
  },
  UNAVAILABLE: {
    status: 503,
    error: 'Registration is temporarily unavailable. Please try again shortly.',
  },
  ERROR: { status: 500, error: 'Could not complete registration' },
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

    const passwordHash = await hashPassword(password)

    // Credentials are minted before the transaction so the refresh token can be
    // persisted inside it — a registration either yields a usable session or no
    // account at all. The access token carries `sv` from the row the transaction
    // actually created, so it can only be stamped after the commit; see below.
    const verifyToken = crypto.randomBytes(32).toString('hex')
    const verifyTokenExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000)
    const refreshTokenExpiry = new Date(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000)

    // The user's id is minted here so the refresh token can be signed with its
    // real subject and still be written inside the transaction. A fresh row is
    // always at session generation 0, which the service asserts before committing.
    const userId = crypto.randomUUID()
    const refreshToken = generateRefreshToken({ userId, sv: 0 })

    const result = await registerWorkspaceOwner({
      userId,
      name,
      email,
      passwordHash,
      workspaceName,
      verifyToken: hashAuthToken(verifyToken),
      verifyTokenExpiry,
      refreshToken,
      refreshTokenExpiry,
    })

    if (!result.ok) {
      const mapped = FAILURE_RESPONSES[result.reason]
      return applySecurityHeaders(
        NextResponse.json({ error: mapped.error }, { status: mapped.status }),
      )
    }

    const { owner } = result

    const accessToken = generateAccessToken({
      userId: owner.userId,
      workspaceId: owner.workspaceId,
      email: owner.email,
      sv: owner.sessionVersion,
    })

    // The verification link goes ONLY to the mailbox being verified. It must
    // never appear in this response: returning it would let anyone register
    // (and "verify") an address they do not own, which is the whole thing
    // email verification exists to prevent. No dev-mode exception either —
    // a flag that can leak the token is a flag that will leak it in prod.
    const fullVerifyUrl = `${appBaseUrl()}/verify-email?token=${owner.verifyToken}`

    // Delivery is a side effect, not part of the account. It runs after the
    // commit and its failure — including delivery being switched off by the Phase
    // 0 control — must never turn a completed registration into an error. If
    // delivery is off the account simply stays unverified until mail works;
    // the token is not handed to the registrant as a workaround.
    try {
      const verified = await sendVerificationEmail({ to: owner.email, verifyUrl: fullVerifyUrl, name: owner.name })
      if (!verified) console.error('[auth:register] verification email was NOT delivered; see [transactional:send] above')
      await sendWelcomeEmail({ to: owner.email, name: owner.name, workspaceName: owner.workspaceName })
    } catch (emailErr) {
      console.error('[auth:register] verification email not sent:', emailErr)
    }

    // C-06: include role so the client AuthContext can derive isAdmin correctly.
    // H-01: accessToken is set as an httpOnly cookie — omit from JSON body.
    const response = NextResponse.json(
      {
        user: {
          id: owner.userId,
          name: owner.name,
          email: owner.email,
          workspaceId: owner.workspaceId,
          role: owner.role,
          emailVerified: false,
        },
        brandId: owner.brandId,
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
