import { scheduleFailedEmailRetries, executePendingRetries } from '@/lib/retry/engine'
import { runJob } from './runner'
import type { JobContext } from './types'

export async function retryEmailsJob(ctx: JobContext) {
  return runJob('retry-emails', ctx, async () => {
    const scheduleResult = await scheduleFailedEmailRetries()
    const executeResult = await executePendingRetries()

    return {
      scheduled: scheduleResult.scheduled,
      alreadyScheduled: scheduleResult.alreadyScheduled,
      maxAttemptsReached: scheduleResult.maxAttemptsReached,
      retriesExecuted: executeResult.total,
      succeeded: executeResult.succeeded,
      failed: executeResult.failed,
      rescheduled: executeResult.rescheduled,
    }
  })
}
