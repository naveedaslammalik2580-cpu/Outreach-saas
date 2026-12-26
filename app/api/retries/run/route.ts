import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getUserById } from '@/lib/db'
import { Role } from '@/lib/db/types'
import { retryEmailsJob } from '@/lib/jobs/retry-emails'
import { successResponse, errorResponse, forbiddenResponse } from '@/lib/api/response'
import {
  BACKGROUND_JOBS_DISABLED_MESSAGE,
  isBackgroundJobsEnabled,
} from '@/lib/safety/controls'

/**
 * Manual retry run. Goes through `retryEmailsJob` — the same job-locked
 * path the cron tick uses — never the engine directly, so a manual run and
 * a scheduled tick cannot execute the same retries concurrently.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isBackgroundJobsEnabled()) {
    return errorResponse(BACKGROUND_JOBS_DISABLED_MESSAGE, 503)
  }

  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const user = await getUserById(ctx.userId)
      if (!user || user.role !== Role.ADMIN) return forbiddenResponse()

      const result = await retryEmailsJob({ triggeredBy: 'manual', userId: ctx.userId })
      if (!result.success) {
        return errorResponse(result.error ?? 'Failed to run retries', 500)
      }

      const data = result.data ?? {}
      // Lock held by a concurrent tick: nothing ran here. Keep the usual
      // response shape (zeroed counters) and say why.
      if (data.skipped) {
        return successResponse({
          skipped: data.skipped,
          scheduled: 0,
          alreadyScheduled: 0,
          maxAttemptsReached: 0,
          retriesExecuted: 0,
          succeeded: 0,
          failed: 0,
          rescheduled: 0,
        })
      }

      return successResponse({
        scheduled: data.scheduled,
        alreadyScheduled: data.alreadyScheduled,
        maxAttemptsReached: data.maxAttemptsReached,
        retriesExecuted: data.retriesExecuted,
        succeeded: data.succeeded,
        failed: data.failed,
        rescheduled: data.rescheduled,
      })
    } catch {
      return errorResponse('Failed to run retries', 500)
    }
  })(request)
}
