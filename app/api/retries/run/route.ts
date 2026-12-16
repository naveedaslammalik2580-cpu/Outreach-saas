import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getUserById } from '@/lib/db'
import { Role } from '@/lib/db/types'
import { scheduleFailedEmailRetries, executePendingRetries } from '@/lib/retry/engine'
import { successResponse, errorResponse, forbiddenResponse } from '@/lib/api/response'
import {
  BACKGROUND_JOBS_DISABLED_MESSAGE,
  isBackgroundJobsEnabled,
} from '@/lib/safety/controls'

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isBackgroundJobsEnabled()) {
    return errorResponse(BACKGROUND_JOBS_DISABLED_MESSAGE, 503)
  }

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
