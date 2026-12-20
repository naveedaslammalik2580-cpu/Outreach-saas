import { NextRequest, NextResponse } from 'next/server'
import { sequenceWorkerJob } from '@/lib/jobs/sequence-worker'
import { isCronAuthorized } from '@/lib/security/cronAuth'
import {
  BACKGROUND_JOBS_DISABLED_MESSAGE,
  isBackgroundJobsEnabled,
} from '@/lib/safety/controls'
import { successResponse, errorResponse, unauthorizedResponse } from '@/lib/api/response'

export const dynamic = 'force-dynamic'

/**
 * Cron trigger for due sequence work.
 *
 * Vercel has no long-lived process, so node-cron never fires there. An
 * external scheduler (Supabase pg_cron + pg_net) POSTs here every few
 * minutes with `Authorization: Bearer <CRON_SECRET>`. The same secret lives
 * in the Vercel env and in Supabase Vault; it is never logged.
 *
 * Fail-closed at every layer: no CRON_SECRET configured means nothing is
 * authorized, a wrong secret is a plain 401, and BACKGROUND_JOBS_ENABLED
 * must still be exactly "true" or the job does not run. The job itself goes
 * through runJob, so the distributed lock and the restricted worker
 * database identity apply exactly as they do for the in-process scheduler.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isCronAuthorized(request.headers.get('authorization'))) {
    return unauthorizedResponse()
  }

  if (!isBackgroundJobsEnabled()) {
    return errorResponse(BACKGROUND_JOBS_DISABLED_MESSAGE, 503)
  }

  const result = await sequenceWorkerJob({ triggeredBy: 'cron' })

  if (!result.success) {
    // runJob already logged the failure; the response carries no internals.
    return errorResponse('Cron run failed', 500)
  }

  return successResponse({
    job: result.jobName,
    durationMs: result.durationMs,
    ...(result.data ?? {}),
  })
}
