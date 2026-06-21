import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getUserById } from '@/lib/db'
import { Role } from '@/lib/db/types'
import { scheduleFailedEmailRetries, executePendingRetries } from '@/lib/retry/engine'
import { successResponse, errorResponse, forbiddenResponse } from '@/lib/api/response'

export async function POST(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const user = await getUserById(ctx.userId)
      if (!user || user.role !== Role.ADMIN) return forbiddenResponse()

      const scheduleResult = await scheduleFailedEmailRetries()
      const executeResult = await executePendingRetries()

      return successResponse({
        scheduled: scheduleResult.scheduled,
        alreadyScheduled: scheduleResult.alreadyScheduled,
        maxAttemptsReached: scheduleResult.maxAttemptsReached,
        retriesExecuted: executeResult.total,
        succeeded: executeResult.succeeded,
        failed: executeResult.failed,
        rescheduled: executeResult.rescheduled,
      })
    } catch {
      return errorResponse('Failed to run retries', 500)
    }
  })(request)
}
