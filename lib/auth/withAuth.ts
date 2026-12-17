import { NextRequest, NextResponse } from 'next/server'
import type { Role } from '@prisma/client'
import { verifyAccessToken } from '@/lib/auth/jwt'
import { prisma } from '@/lib/db/client'
import { isDatabaseUnavailable } from '@/lib/db/availability'
import { consumeRateLimit } from '@/lib/security/rate-limiter'
import { applySecurityHeaders } from '@/lib/security/headers'
import { validateCsrfToken } from '@/lib/security/csrf'
import { getOrCreateRequestId } from '@/lib/api/request'

export type AuthContext = {
  userId: string
  workspaceId: string
  email: string
  /**
   * The authenticated user row, as read by this request's own authorization
   * check.
   *
   * `withAuth` must read the user row anyway to compare `sessionVersion`, and
   * `resolveActor` then needed the same row for workspace and role — two
   * sequential reads of one row on every authenticated request. Against a remote
   * database each round trip is the dominant cost, so the columns both need are
   * now fetched once and handed on.
   *
   * This is **not** a cache: it is read fresh from the database inside the
   * request it authorizes, and never reused across requests. Workspace and role
   * are therefore still re-read per request, exactly as before.
   */
  account: AuthenticatedAccount
}

/** Columns the authorization check and `resolveActor` both need. */
export type AuthenticatedAccount = {
  id: string
  workspaceId: string
  role: Role
  email: string
  name: string
  sessionVersion: number
  emailVerified: boolean
  createdAt: Date
  updatedAt: Date
}

export type AuthenticatedRequest = NextRequest & {
  auth: AuthContext
}

type ProtectedHandler = (
  request: NextRequest,
  context: AuthContext,
) => Promise<NextResponse>

const CSRF_SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/**
 * Clears the auth pair on a response.
 *
 * Only for a session proven dead against the database (account gone, or a
 * stale session generation). Never for a transient failure: the refresh
 * cookie is the person's way back in once the database answers again.
 */
function clearAuthCookies(response: NextResponse): NextResponse {
  const base = {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    maxAge: 0,
    path: '/',
  }
  response.cookies.set('access_token', '', base)
  response.cookies.set('refresh_token', '', base)
  return response
}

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
    // Selects the columns `resolveActor` also needs, so the request does not pay
    // for a second round trip to re-read the same row. Still only non-secret
    // columns; no password hash, reset or verification token is fetched.
    // A database that would not answer is not a signed-out user. Collapsing
    // the two, as the old catch-and-return-null did, answered 401 —
    // including the Phase 0 guard simply being switched off — and the
    // client, quite correctly for a 401, sent the person to /login, where
    // the edge saw a signature-valid cookie and bounced them back to
    // /dashboard: the infinite reload loop of 2026-12-17. Unavailability
    // is a 503 and the cookies are left exactly as they are, because the
    // session may be perfectly alive once the database answers again.
    let account: AuthenticatedAccount | null
    try {
      account = await prisma.user.findUnique({
        where: { id: payload.userId },
        select: {
          id: true,
          workspaceId: true,
          role: true,
          email: true,
          name: true,
          sessionVersion: true,
          // The remaining non-secret profile columns, so `/api/auth/me` can be
          // answered from this row instead of re-reading it. Extra columns on a
          // row already being fetched cost nothing measurable; a second round
          // trip costs the full network latency.
          emailVerified: true,
          createdAt: true,
          updatedAt: true,
        },
      })
    } catch (error) {
      if (isDatabaseUnavailable(error)) {
        return withId(
          NextResponse.json(
            { error: 'Service temporarily unavailable' },
            { status: 503 },
          ),
        )
      }
      throw error
    }

    if (!account) {
      // The token is signature-valid but its account is gone, so the session
      // is genuinely dead. Clear BOTH cookies: leaving the refresh cookie
      // behind is what let the edge keep treating this browser as signed in
      // and bounce /login back to /dashboard forever.
      return withId(clearAuthCookies(NextResponse.json({ error: 'Unauthorized' }, { status: 401 })))
    }
    if (payload.sv !== account.sessionVersion) {
      // Deliberately the same generic message as any other auth failure.
      // Both cookies go, for the same reason as above: the refresh token
      // carries the same dead generation, so keeping it only feeds the
      // /login <-> /dashboard bounce.
      return withId(clearAuthCookies(NextResponse.json({ error: 'Unauthorized' }, { status: 401 })))
    }

    // H-09: validate CSRF token for cookie-authenticated, state-mutating requests.
    if (!extracted.fromBearer && !CSRF_SAFE_METHODS.has(request.method)) {
      if (!validateCsrfToken(request)) {
        return withId(NextResponse.json({ error: 'Invalid CSRF token' }, { status: 403 }))
      }
    }

    const rl = await consumeRateLimit('api', account.id)
    if (!rl.allowed) {
      const retryAfter = Math.ceil(rl.msBeforeNext / 1000)
      const res = NextResponse.json({ error: 'Too many requests' }, { status: 429 })
      res.headers.set('Retry-After', String(retryAfter))
      return withId(res)
    }

    // Context comes from the fresh account row read above, never from the
    // JWT claims: workspaceId/email in the token are whatever was true when
    // it was minted (up to 15 minutes ago), so a workspace move or email
    // change would otherwise leave routes acting on stale identity. The
    // token proves who; the row says where they belong now.
    const result = await handler(request, {
      userId: account.id,
      workspaceId: account.workspaceId,
      email: account.email,
      account,
    })

    return withId(result)
  }
}
