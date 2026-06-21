import { prisma } from '@/lib/db/client'
import { dispatchCampaign } from '@/lib/email/dispatcher'
import { runJob } from './runner'
import type { JobContext } from './types'

export async function sendCampaignsJob(ctx: JobContext) {
  return runJob('send-campaigns', ctx, async () => {
    const activeCampaigns = await prisma.campaign.findMany({
      where: { status: 'ACTIVE' },
      select: {
        id: true,
        name: true,
        ownerId: true,
        workspaceId: true,
      },
    })

    let totalSent = 0
    let totalFailed = 0
    let totalSkipped = 0
    const campaignResults: Array<{
      campaignId: string
      name: string
      sent: number
      failed: number
      skipped: number
    }> = []

    for (const campaign of activeCampaigns) {
      try {
        const result = await dispatchCampaign(campaign.id, campaign.ownerId)
        totalSent += result.sent
        totalFailed += result.failed
        totalSkipped += result.skipped
        campaignResults.push({
          campaignId: campaign.id,
          name: campaign.name,
          sent: result.sent,
          failed: result.failed,
          skipped: result.skipped,
        })
      } catch (err) {
        console.error(`[job:send-campaigns] Campaign ${campaign.id} failed:`, err)
        totalFailed++
      }
    }

    return {
      campaignsProcessed: activeCampaigns.length,
      totalSent,
      totalFailed,
      totalSkipped,
      campaigns: campaignResults,
    }
  })
}
