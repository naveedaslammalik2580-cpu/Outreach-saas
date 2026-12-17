import { prisma } from '@/lib/db/client'
import { runJob } from './runner'
import type { JobContext } from './types'

/**
 * #41: reset the dailySent display counter at each workspace's local
 * midnight, matching the workspace-timezone day the enforced sender limit
 * uses (workspaceDay in lib/server/quota.ts). Runs hourly; only workspaces
 * whose local hour is 00 are reset. The enforced limit itself is day-keyed
 * usage rows and needs no reset.
 */
export function isLocalMidnightHour(at: Date, timeZone: string): boolean {
  try {
    const hour = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      hourCycle: 'h23',
    }).format(at)
    return hour === '00'
  } catch {
    return at.getUTCHours() === 0
  }
}

export async function resetDailyLimitsJob(ctx: JobContext) {
  return runJob('reset-daily-limits', ctx, async () => {
    const now = new Date()
    const workspaces = await prisma.workspace.findMany({
      select: { id: true, timezone: true },
    })
    const due = workspaces
      .filter((w: { id: string; timezone: string }) => isLocalMidnightHour(now, w.timezone))
      .map((w: { id: string; timezone: string }) => w.id)
    if (due.length === 0) return { accountsReset: 0, workspacesReset: 0 }
    const result = await prisma.senderAccount.updateMany({
      where: { workspaceId: { in: due } },
      data: { dailySent: 0 },
    })
    return { accountsReset: result.count, workspacesReset: due.length }
  })
}
