import { prisma } from '@/lib/db/client'
import { EmailSource } from '@prisma/client'
import { campaignIdempotencyKey, sendEmail } from './sender'
import type { SendEmailResult } from './sender'
import { evaluateCampaignApproval } from '@/lib/server/campaignApproval'

export type DispatchResult = {
  campaignId: string
  total: number
  sent: number
  skipped: number
  failed: number
  /** Messages whose provider outcome is unknown; never retried automatically. */
  uncertain: number
  /** Set when the campaign is not cleared to send. Nothing was dispatched. */
  blockedReason?: string
  /**
   * Set when dispatch stopped because a daily limit (campaign or sender)
   * was reached. Remaining recipients stay PENDING for the daily reset —
   * they were not failed.
   */
  limitReached?: 'campaign' | 'sender'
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

  // Being ACTIVE is not consent to send. A campaign that nobody approved — or
  // that was edited after approval — is blocked here rather than quietly
  // dispatched, and it is never auto-approved to unblock it.
  const approval = evaluateCampaignApproval(campaign)
  if (!approval.approved) {
    return {
      campaignId,
      total: 0,
      sent: 0,
      skipped: 0,
      failed: 0,
      uncertain: 0,
      blockedReason: approval.blockedReason,
      results: [],
    }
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
    uncertain: 0,
    results: [],
  }

  if (campaignLeads.length === 0) {
    return result
  }

  // No local headroom calculation and no p-limit: capacity is reserved per
  // message by the shared quota service, which is the only thing that can
  // coordinate across processes. Sending is sequential so each reservation is
  // observed by the next attempt.
  for (const cl of campaignLeads) {
    if (result.limitReached) {
      result.skipped++
      continue
    }
    await (async () => {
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
        source: EmailSource.CAMPAIGN,
        // Deterministic, so re-running a campaign cannot send the same lead a
        // second copy.
        idempotencyKey: campaignIdempotencyKey(campaignId, lead.id),
      })

      result.results.push({
        leadId: lead.id,
        email: lead.email,
        result: sendResult,
      })

      if (
        sendResult.reason === 'CAMPAIGN_DAILY_LIMIT_REACHED' ||
        sendResult.reason === 'SENDER_THRESHOLD_REACHED'
      ) {
        // A daily cap is pacing, not a failure: this lead and everyone
        // after them stay PENDING and dispatch stops for today. Marking
        // them FAILED (the old behaviour for the sender cap) burned the
        // rest of the campaign permanently.
        result.limitReached =
          sendResult.reason === 'CAMPAIGN_DAILY_LIMIT_REACHED' ? 'campaign' : 'sender'
        result.skipped++
        return
      }

      if (sendResult.success) {
        result.sent++
        await prisma.campaignLead.update({
          where: { id: cl.id },
          data: { status: 'SENT' },
        })
      } else if (sendResult.uncertain) {
        // The provider may have accepted it. Left as PENDING would invite a
        // resend, so it is parked and surfaced for reconciliation instead.
        result.uncertain++
        await prisma.campaignLead.update({
          where: { id: cl.id },
          data: { status: 'FAILED' },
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
    })()
  }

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
