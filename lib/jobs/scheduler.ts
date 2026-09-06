import cron from 'node-cron'
import { BACKGROUND_JOBS_DISABLED_MESSAGE, isBackgroundJobsEnabled } from '@/lib/safety/controls'
import { sendCampaignsJob } from './send-campaigns'
import { sendFollowUpsJob } from './send-followups'
import { resetDailyLimitsJob } from './reset-daily-limits'
import { warmupCheckerJob } from './warmup-checker'
import { retryEmailsJob } from './retry-emails'
import type { JobContext } from './types'

const globalForCron = globalThis as unknown as {
  cronRegistered: boolean
}

const CRON_CTX: JobContext = { triggeredBy: 'cron' }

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

  cron.schedule('*/5 * * * *', async () => {
    await sendCampaignsJob(CRON_CTX)
  })

  cron.schedule('*/10 * * * *', async () => {
    await sendFollowUpsJob(CRON_CTX)
  })

  cron.schedule('0 * * * *', async () => {
    await warmupCheckerJob(CRON_CTX)
  })

  cron.schedule('0 0 * * *', async () => {
    await resetDailyLimitsJob(CRON_CTX)
  })

  cron.schedule('*/15 * * * *', async () => {
    await retryEmailsJob(CRON_CTX)
  })

  console.log('[scheduler] All cron jobs registered ✅')
  console.log('  • */5  min  — send-campaigns')
  console.log('  • */10 min  — send-followups')
  console.log('  • hourly    — warmup-checker')
  console.log('  • midnight  — reset-daily-limits')
  console.log('  • */15 min  — retry-emails')
}
