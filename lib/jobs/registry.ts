import { sendCampaignsJob } from './send-campaigns'
import { sequenceWorkerJob } from './sequence-worker'
import { resetDailyLimitsJob } from './reset-daily-limits'
import { warmupCheckerJob } from './warmup-checker'
import { retryEmailsJob } from './retry-emails'
import { JOB_SCHEDULE, type JobName } from './schedule'
import type { JobContext, JobResult } from './types'

/**
 * The one place job names are paired with job functions.
 *
 * Every job here goes through runJob (lib/jobs/runner.ts), which takes the
 * DB-backed JobLock for that name before running — so two overlapping
 * triggers of the same job cannot double-process, whichever route or
 * scheduler fired them. The external cron route and the admin manual-run
 * route both dispatch through this map.
 */
export const JOB_FUNCTIONS: Record<JobName, (ctx: JobContext) => Promise<JobResult>> = {
  'send-campaigns': sendCampaignsJob,
  'sequence-worker': sequenceWorkerJob,
  'warmup-checker': warmupCheckerJob,
  'reset-daily-limits': resetDailyLimitsJob,
  'retry-emails': retryEmailsJob,
}

export function isJobName(value: unknown): value is JobName {
  return typeof value === 'string' && JOB_SCHEDULE.some((job) => job.name === value)
}
