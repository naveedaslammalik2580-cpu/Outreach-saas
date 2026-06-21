import { prisma } from '@/lib/db/client'
import { runJob } from './runner'
import type { JobContext } from './types'

export async function warmupCheckerJob(ctx: JobContext) {
  return runJob('warmup-checker', ctx, async () => {
    let promotedToWarm = 0
    let demotedToWarming = 0

    const warmingAccounts = await prisma.senderAccount.findMany({
      where: { warmupStatus: 'WARMING', isActive: true },
    })

    for (const account of warmingAccounts) {
      const utilizationRate =
        account.dailyLimit > 0 ? account.dailySent / account.dailyLimit : 0

      if (utilizationRate >= 0.8 && account.dailyLimit >= 50) {
        await prisma.senderAccount.update({
          where: { id: account.id },
          data: { warmupStatus: 'WARM' },
        })
        promotedToWarm++
      }
    }

    const warmAccounts = await prisma.senderAccount.findMany({
      where: { warmupStatus: 'WARM', isActive: true },
    })

    for (const account of warmAccounts) {
      if (account.dailySent === 0 && account.dailyLimit >= 50) {
        await prisma.senderAccount.update({
          where: { id: account.id },
          data: { warmupStatus: 'WARMING' },
        })
        demotedToWarming++
      }
    }

    return { promotedToWarm, demotedToWarming }
  })
}
