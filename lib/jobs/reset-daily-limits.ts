import { prisma } from '@/lib/db/client'
import { runJob } from './runner'
import type { JobContext } from './types'

export async function resetDailyLimitsJob(ctx: JobContext) {
  return runJob('reset-daily-limits', ctx, async () => {
    const result = await prisma.senderAccount.updateMany({
      data: { dailySent: 0 },
    })

    return {
      accountsReset: result.count,
    }
  })
}
