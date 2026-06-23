import { prisma } from '@/lib/db/client'
import { dispatchDueFollowUps } from '@/lib/email/followup-dispatcher'
import { runJob } from './runner'
import type { JobContext } from './types'

export async function sendFollowUpsJob(ctx: JobContext) {
  return runJob('send-followups', ctx, async () => {
    const workspaces = await prisma.workspace.findMany({
      select: { id: true, name: true },
    })

    let totalSent = 0
    let totalFailed = 0
    let totalSkipped = 0

    for (const workspace of workspaces) {
      try {
        const result = await dispatchDueFollowUps(workspace.id)
        totalSent += result.sent
        totalFailed += result.failed
        totalSkipped += result.skipped
      } catch (err) {
        console.error(`[job:send-followups] Workspace ${workspace.id} failed:`, err)
        totalFailed++
      }
    }

    return {
      workspacesProcessed: workspaces.length,
      totalSent,
      totalFailed,
      totalSkipped,
    }
  })
}
