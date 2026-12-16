import { prisma } from '@/lib/db/client'
import { effectiveSenderDailyLimit } from '@/lib/workflow/constants'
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
      // Utilisation of the limit actually enforced (min of dailyLimit and
      // the warmup ramp): against the raw dailyLimit a WARMING sender capped
      // by the ramp could never reach 80% and would never promote.
      const enforcedLimit = effectiveSenderDailyLimit(account)
      const utilizationRate =
        enforcedLimit > 0 ? account.dailySent / enforcedLimit : 0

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
