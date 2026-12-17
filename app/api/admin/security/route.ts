import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getUserById } from '@/lib/db'
import { Role } from '@/lib/db/types'
import { forbiddenResponse, errorResponse, successResponse } from '@/lib/api/response'
import { getSecurityHeaders } from '@/lib/security/headers'
import { MAX_RETRY_ATTEMPTS } from '@/lib/retry/constants'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const user = await getUserById(ctx.userId)
      if (!user || user.role !== Role.ADMIN) return forbiddenResponse()

      const snapshot = {
        rateLimiting: {
          auth: { points: 10, duration: 60, blockDuration: 300 },
          api: { points: 120, duration: 60, blockDuration: 60 },
          emailSend: { points: 5, duration: 60, blockDuration: 120 },
          webhook: { points: 60, duration: 60, blockDuration: 60 },
        },
        securityHeaders: Object.keys(getSecurityHeaders()),
        retryPolicy: {
          maxAttempts: MAX_RETRY_ATTEMPTS,
          backoffMinutes: { 1: 5, 2: 30, 3: 120 },
        },
        csrf: {
          enabled: false,
          note: 'Module implemented in lib/security/csrf.ts but not applied to any route handler.',
        },
        environment: process.env.NODE_ENV ?? 'unknown',
      }

      return successResponse(snapshot)
    } catch {
      return errorResponse('Failed to retrieve security status', 500)
    }
  })(request)
}
