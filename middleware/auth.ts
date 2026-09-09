import { NextRequest, NextResponse } from 'next/server'
import { verifyAccessToken } from '@/lib/auth/jwt'
import { prisma } from '@/lib/db/client'
import { consumeRateLimit } from '@/lib/security/rate-limiter'
import { applySecurityHeaders } from '@/lib/security/headers'
import { validateCsrfToken } from '@/lib/security/csrf'
import { getOrCreateRequestId } from '@/lib/utils/request'

export type AuthContext = {
  userId: string
  workspaceId: string
  email: string
}

export type AuthenticatedRequest = NextRequest & {
  auth: AuthContext
}

type ProtectedHandler = (
  request: NextRequest,
  context: AuthContext,
) => Promise<NextResponse>

const CSRF_SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

function extractToken(request: NextRequest): { token: string; fromBearer: boolean } | null {
  const authHeader = request.headers.get('authorization')
  if (authHeader?.startsWith('Bearer ')) {
    return { token: authHeader.slice(7), fromBearer: true }
  }
  const cookieToken = request.cookies.get('access_token')?.value
  if (cookieToken) return { token: cookieToken, fromBearer: false }
  return null
}

export function withAuth(handler: ProtectedHandler) {
  return async (request: NextRequest): Promise<NextResponse> => {
    // L-06: generate or propagate a correlation ID so all log lines for this
    // request can be grouped in Sentry / Azure Monitor by X-Request-ID.
    const requestId = getOrCreateRequestId(request)

    const withId = (res: NextResponse): NextResponse => {
      res.headers.set('X-Request-ID', requestId)
      return applySecurityHeaders(res)
    }

    const extracted = extractToken(request)
    if (!extracted) {
      return withId(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }))
    }

    const payload = verifyAccessToken(extracted.token)
    if (!payload) {
      return withId(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }))
    }

    // A valid signature is not enough. Every credential carries the session
    // generation it was minted under, and it is honoured only while that still
    // matches the stored one — so a password reset invalidates earlier tokens
    // the instant it commits, including one minted in the same second.
    //
    // This is the database-backed check every authenticated route passes
    // through. The edge middleware's cookie check is a redirect convenience and
    // is not relied on for authorization.
    const account = await prisma.user
      .findUnique({
        where: { id: payload.userId },
        select: { sessionVersion: true },
      })
      .catch(() => null)

    if (!account) {
      return withId(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }))
    }
    if (payload.sv !== account.sessionVersion) {
      // Deliberately the same generic message as any other auth failure.
      const res = NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
      res.cookies.set('access_token', '', {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        maxAge: 0,
        path: '/',
      })
      return withId(res)
    }

    // H-09: validate CSRF token for cookie-authenticated, state-mutating requests.
    if (!extracted.fromBearer && !CSRF_SAFE_METHODS.has(request.method)) {
      if (!validateCsrfToken(request)) {
        return withId(NextResponse.json({ error: 'Invalid CSRF token' }, { status: 403 }))
      }
    }

    const rl = await consumeRateLimit('api', payload.userId)
    if (!rl.allowed) {
      const retryAfter = Math.ceil(rl.msBeforeNext / 1000)
      const res = NextResponse.json({ error: 'Too many requests' }, { status: 429 })
      res.headers.set('Retry-After', String(retryAfter))
      return withId(res)
    }

    const result = await handler(request, {
      userId: payload.userId,
      workspaceId: payload.workspaceId,
      email: payload.email,
    })

    return withId(result)
  }
}
