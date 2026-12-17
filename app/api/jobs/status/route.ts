import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getUserById } from '@/lib/db'
import { Role } from '@/lib/db/types'
import { successResponse, errorResponse, forbiddenResponse } from '@/lib/api/response'
import { JOB_SCHEDULE } from '@/lib/jobs/schedule'
import type { SequenceWorkerLastRun } from '@/lib/jobs/types'

export const dynamic = 'force-dynamic'

const globalForCron = globalThis as unknown as {
  cronRegistered: boolean
  sequenceWorkerLastRun?: SequenceWorkerLastRun
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const user = await getUserById(ctx.userId)
      if (!user || user.role !== Role.ADMIN) return forbiddenResponse()

      return successResponse({
        schedulerActive: globalForCron.cronRegistered === true,
        environment: process.env.NODE_ENV,
        jobs: JOB_SCHEDULE,
        // Null until the sequence worker completes a pass on this process,
        // so a silently unscheduled worker is visible instead of assumed.
        sequenceWorkerLastRun: globalForCron.sequenceWorkerLastRun ?? null,
      })
    } catch {
      return errorResponse('Failed to fetch job status', 500)
    }
  })(request)
}
