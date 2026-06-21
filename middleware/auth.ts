import { NextRequest, NextResponse } from 'next/server'
import { verifyAccessToken } from '@/lib/auth/jwt'
import { consumeRateLimit } from '@/lib/security/rate-limiter'
import { applySecurityHeaders } from '@/lib/security/headers'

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

function extractToken(request: NextRequest): string | null {
  const authHeader = request.headers.get('authorization')
  if (authHeader?.startsWith('Bearer ')) {
    return authHeader.slice(7)
  }
  return request.cookies.get('access_token')?.value ?? null
}

export function withAuth(handler: ProtectedHandler) {
  return async (request: NextRequest): Promise<NextResponse> => {
    const token = extractToken(request)
    if (!token) {
      return applySecurityHeaders(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }))
    }

    const payload = verifyAccessToken(token)
    if (!payload) {
      return applySecurityHeaders(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }))
    }

    const rl = await consumeRateLimit('api', payload.userId)
    if (!rl.allowed) {
      const retryAfter = Math.ceil(rl.msBeforeNext / 1000)
      const res = NextResponse.json({ error: 'Too many requests' }, { status: 429 })
      res.headers.set('Retry-After', String(retryAfter))
      return applySecurityHeaders(res)
    }

    const result = await handler(request, {
      userId: payload.userId,
      workspaceId: payload.workspaceId,
      email: payload.email,
    })

    return applySecurityHeaders(result)
  }
}
