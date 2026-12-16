import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getUserById } from '@/lib/db'
import { Role } from '@/lib/db/types'
import { sendCampaignsJob } from '@/lib/jobs/send-campaigns'
import { sequenceWorkerJob } from '@/lib/jobs/sequence-worker'
import { resetDailyLimitsJob } from '@/lib/jobs/reset-daily-limits'
import { warmupCheckerJob } from '@/lib/jobs/warmup-checker'
import { retryEmailsJob } from '@/lib/jobs/retry-emails'
import { successResponse, errorResponse, forbiddenResponse } from '@/lib/api/response'
import { z } from 'zod'
import type { JobContext } from '@/lib/jobs/types'
import {
  BACKGROUND_JOBS_DISABLED_MESSAGE,
  isBackgroundJobsEnabled,
} from '@/lib/safety/controls'

const jobSchema = z.object({
  job: z.enum(['send-campaigns', 'sequence-worker', 'reset-daily', 'warmup-checker', 'retry-emails']),
})

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isBackgroundJobsEnabled()) {
    return errorResponse(BACKGROUND_JOBS_DISABLED_MESSAGE, 503)
  }

  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const user = await getUserById(ctx.userId)
      if (!user || user.role !== Role.ADMIN) return forbiddenResponse()

      const body: unknown = await request.json()
      const parsed = jobSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.errors[0]?.message ?? 'Invalid job name')
      }

      const jobCtx: JobContext = {
        triggeredBy: 'manual',
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      }

      let result
      switch (parsed.data.job) {
        case 'send-campaigns':
          result = await sendCampaignsJob(jobCtx)
          break
        case 'sequence-worker':
          result = await sequenceWorkerJob(jobCtx)
          break
        case 'reset-daily':
          result = await resetDailyLimitsJob(jobCtx)
          break
        case 'warmup-checker':
          result = await warmupCheckerJob(jobCtx)
          break
        case 'retry-emails':
          result = await retryEmailsJob(jobCtx)
          break
      }

      return successResponse(result)
    } catch {
      return errorResponse('Failed to run job', 500)
    }
  })(request)
}
