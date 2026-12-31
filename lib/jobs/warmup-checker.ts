import { prisma } from '@/lib/db/client'
import { effectiveSenderDailyLimit } from '@/lib/workflow/constants'
import { runJob } from './runner'
import type { JobContext } from './types'

export async function warmupCheckerJob(ctx: JobContext) {
  return runJob('warmup-checker', ctx, async () => {
    let promotedToWarm = 0
    const demotedToWarming = 0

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

      // #41: one busy day is not warmup. Require the sender to be at least
      // a week old as well as sustaining >=80% of its enforced limit.
      const ageMs = Date.now() - new Date(account.createdAt).getTime()
      if (utilizationRate >= 0.8 && account.dailyLimit >= 50 && ageMs >= 7 * 24 * 60 * 60 * 1000) {
        await prisma.senderAccount.update({
          where: { id: account.id },
          data: { warmupStatus: 'WARM' },
        })
        promotedToWarm++
      }
    }

    // #41: a WARM sender is NOT demoted for dailySent === 0. That fired
    // every midnight after the daily reset (and on any quiet day), so the
    // badge flapped daily and meant nothing. Demotion needs a real signal
    // (bounces/complaints/inactivity window) that is not stored yet;
    // until then warmup status only moves forward. `demotedToWarming`
    // stays in the result shape for callers and is always 0.

    return { promotedToWarm, demotedToWarming }
  })
}
