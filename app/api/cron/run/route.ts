import { NextRequest, NextResponse } from 'next/server'
import { JOB_FUNCTIONS, isJobName } from '@/lib/jobs/registry'
import type { JobName } from '@/lib/jobs/schedule'
import { isCronAuthorized } from '@/lib/security/cronAuth'
import {
  BACKGROUND_JOBS_DISABLED_MESSAGE,
  isBackgroundJobsEnabled,
} from '@/lib/safety/controls'
import { successResponse, errorResponse, unauthorizedResponse } from '@/lib/api/response'

export const dynamic = 'force-dynamic'

/**
 * Cron trigger for all five background jobs.
 *
 * Vercel has no long-lived process, so node-cron never fires there. An
 * external scheduler (Supabase pg_cron + pg_net) POSTs here on each job's
 * own interval with `Authorization: Bearer <CRON_SECRET>` and a JSON body
 * naming the job: { "job": "retry-emails" }. A body without a job defaults
 * to the sequence worker, which keeps the original pg_cron schedule working
 * unchanged. The same secret lives in the Vercel env and in Supabase Vault;
 * it is never logged.
 *
 * Fail-closed at every layer: no CRON_SECRET configured means nothing is
 * authorized, a wrong secret is a plain 401, an unknown job name is a 400,
 * and BACKGROUND_JOBS_ENABLED must still be exactly "true" or nothing runs.
 * Each job goes through runJob, so the distributed JobLock and the
 * restricted worker database identity apply — calling this route twice at
 * once for the same job cannot double-process; the second call returns
 * { skipped: "lock-held" }.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isCronAuthorized(request.headers.get('authorization'))) {
    return unauthorizedResponse()
  }

  if (!isBackgroundJobsEnabled()) {
    return errorResponse(BACKGROUND_JOBS_DISABLED_MESSAGE, 503)
  }

  let job: JobName = 'sequence-worker'
  const body: unknown = await request.json().catch(() => null)
  if (body && typeof body === 'object' && 'job' in body) {
    const requested = (body as { job: unknown }).job
    if (!isJobName(requested)) {
      return errorResponse('Unknown job', 400)
    }
    job = requested
  }

  const result = await JOB_FUNCTIONS[job]({ triggeredBy: 'cron' })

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
