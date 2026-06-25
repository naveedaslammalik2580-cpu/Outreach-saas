import pLimit from 'p-limit'
import { prisma } from '@/lib/db/client'
import { sendEmail } from './sender'
import type { SendEmailResult } from './sender'

export type DispatchResult = {
  campaignId: string
  total: number
  sent: number
  skipped: number
  failed: number
  results: Array<{
    leadId: string
    email: string
    result: SendEmailResult
  }>
}

export async function dispatchCampaign(
  campaignId: string,
  sentById: string,
): Promise<DispatchResult> {
  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    include: { senderAccount: true },
  })

  if (!campaign) {
    throw new Error('Campaign not found')
  }

  if (!campaign.senderAccountId || !campaign.senderAccount) {
    throw new Error('Campaign has no sender account assigned')
  }

  if (campaign.status !== 'ACTIVE') {
    throw new Error('Campaign must be ACTIVE to dispatch')
  }

  const campaignLeads = await prisma.campaignLead.findMany({
    where: { campaignId, status: 'PENDING' },
    include: { lead: true },
  })

  const result: DispatchResult = {
    campaignId,
    total: campaignLeads.length,
    sent: 0,
    skipped: 0,
    failed: 0,
    results: [],
  }

  if (campaignLeads.length === 0) {
    return result
  }

  const senderAccount = campaign.senderAccount
  const headroom = senderAccount.dailyLimit - senderAccount.dailySent

  if (headroom <= 0) {
    result.skipped = campaignLeads.length
    return result
  }

  const toSend = campaignLeads.slice(0, headroom)
  const limit = pLimit(3)

  const tasks = toSend.map((cl) =>
    limit(async () => {
      // H-16: guard against a null lead (deleted after campaignLeads was fetched).
      // Without this check, `lead.unsubscribed` crashes the entire batch.
      const lead = cl.lead
      if (!lead) {
        result.skipped++
        return
      }

      if (lead.unsubscribed) {
        result.skipped++
        await prisma.campaignLead.update({
          where: { id: cl.id },
          data: { status: 'UNSUBSCRIBED' },
        })
        return
      }

      const sendResult = await sendEmail({
        to: lead.email,
        senderAccountId: campaign.senderAccountId!,
        subject: campaign.subject,
        body: campaign.body,
        leadId: lead.id,
        sentById,
        campaignId,
      })

      result.results.push({
        leadId: lead.id,
        email: lead.email,
        result: sendResult,
      })

      if (sendResult.success) {
        result.sent++
        await prisma.campaignLead.update({
          where: { id: cl.id },
          data: { status: 'SENT' },
        })
      } else {
        result.failed++
        const isBounce =
          sendResult.error?.includes('bounce') ||
          sendResult.error?.includes('invalid')
        await prisma.campaignLead.update({
          where: { id: cl.id },
          data: { status: isBounce ? 'BOUNCED' : 'FAILED' },
        })
      }
    }),
  )

  await Promise.all(tasks)

  // H-05: update campaign aggregate counters after dispatch completes.
  // Previously these were never written, so the dashboard always showed 0 for
  // sent/bounced regardless of actual delivery.
  if (result.sent > 0 || result.failed > 0) {
    const bouncedCount = result.results.filter(
      (r) => !r.result.success && (r.result.error?.includes('bounce') || r.result.error?.includes('invalid')),
    ).length

    await prisma.campaign.update({
      where: { id: campaignId },
      data: {
        sent: { increment: result.sent },
        ...(bouncedCount > 0 ? { bounced: { increment: bouncedCount } } : {}),
      },
    }).catch((err) => {
      console.error('[dispatcher] Failed to update campaign counters:', err)
    })
  }

  return result
}
