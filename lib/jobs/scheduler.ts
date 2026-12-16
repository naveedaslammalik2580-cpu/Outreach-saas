import cron from 'node-cron'
import { BACKGROUND_JOBS_DISABLED_MESSAGE, isBackgroundJobsEnabled } from '@/lib/safety/controls'
import { sendCampaignsJob } from './send-campaigns'
import { sequenceWorkerJob } from './sequence-worker'
import { resetDailyLimitsJob } from './reset-daily-limits'
import { warmupCheckerJob } from './warmup-checker'
import { retryEmailsJob } from './retry-emails'
import { JOB_SCHEDULE, type JobName } from './schedule'
import type { JobContext, JobResult } from './types'

const globalForCron = globalThis as unknown as {
  cronRegistered: boolean
}

const CRON_CTX: JobContext = { triggeredBy: 'cron' }

const JOB_FUNCTIONS: Record<JobName, (ctx: JobContext) => Promise<JobResult>> = {
  'send-campaigns': sendCampaignsJob,
  'sequence-worker': sequenceWorkerJob,
  'warmup-checker': warmupCheckerJob,
  'reset-daily-limits': resetDailyLimitsJob,
  'retry-emails': retryEmailsJob,
}

export function startScheduler(): void {
  if (!isBackgroundJobsEnabled()) {
    console.info(BACKGROUND_JOBS_DISABLED_MESSAGE)
    return
  }

  if (globalForCron.cronRegistered) {
    console.log('[scheduler] Already registered — skipping')
    return
  }

  globalForCron.cronRegistered = true
  console.log('[scheduler] Registering cron jobs...')

  for (const job of JOB_SCHEDULE) {
    const run = JOB_FUNCTIONS[job.name]
    cron.schedule(job.schedule, async () => {
      await run(CRON_CTX)
    })
  }

  console.log('[scheduler] All cron jobs registered ✅')
  for (const job of JOB_SCHEDULE) {
    console.log(`  • ${job.schedule} — ${job.name}`)
  }
}
