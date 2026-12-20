import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getUserById } from '@/lib/db'
import { Role } from '@/lib/db/types'
import { prisma } from '@/lib/db/client'
import { successResponse, errorResponse, forbiddenResponse } from '@/lib/api/response'
import { JOB_SCHEDULE } from '@/lib/jobs/schedule'
import type { SequenceWorkerLastRun } from '@/lib/jobs/types'

export const dynamic = 'force-dynamic'

const globalForCron = globalThis as unknown as {
  sequenceWorkerLastRun?: SequenceWorkerLastRun
}

/**
 * Job status for admins.
 *
 * Jobs are triggered externally (Supabase pg_cron -> POST /api/cron/run),
 * so there is no in-process scheduler to report on. Last-run times come
 * from the JobLock rows: lockedAt is stamped when a run takes the lock, so
 * it is the start time of the most recent run of that job, and a future
 * expiresAt means a run is in flight right now. A job with no row has
 * never run — visible here instead of assumed.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const user = await getUserById(ctx.userId)
      if (!user || user.role !== Role.ADMIN) return forbiddenResponse()

      const locks = await prisma.jobLock.findMany({
        select: { name: true, lockedAt: true, expiresAt: true },
      })
      const byName = new Map(locks.map((lock) => [lock.name, lock]))
      const now = new Date()

      return successResponse({
        schedulerActive: false,
        trigger: 'external-cron',
        environment: process.env.NODE_ENV,
        jobs: JOB_SCHEDULE.map((job) => {
          const lock = byName.get(job.name)
          return {
            ...job,
            lastRunAt: lock ? lock.lockedAt.toISOString() : null,
            running: lock ? lock.expiresAt > now : false,
          }
        }),
        sequenceWorkerLastRun: globalForCron.sequenceWorkerLastRun ?? null,
      })
    } catch {
      return errorResponse('Failed to fetch job status', 500)
    }
  })(request)
}
