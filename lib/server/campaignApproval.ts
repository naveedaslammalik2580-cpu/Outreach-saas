/**
 * Approval gate for campaigns.
 *
 * Campaigns predate the approval model. `status = ACTIVE` was previously enough
 * to start sending, which meant nobody had to review the content that actually
 * went out.
 *
 * A campaign is now dispatchable only when a person has explicitly approved it
 * and the content still matches what they approved. Legacy campaigns are **not**
 * auto-approved to make them send: an unapproved campaign reports a clear
 * review-required state instead.
 */
import { createHash } from 'crypto'
import { prisma } from '@/lib/db/client'
import { principalBrandAccessWithin } from './brandAccess'

export interface CampaignApprovalState {
  approved: boolean
  /** Set when the campaign cannot send, in words a user can act on. */
  blockedReason?: string
  /** True when it was approved once but has been edited since. */
  needsReapproval?: boolean
}

/**
 * Fingerprint of everything that changes what a recipient receives.
 *
 * The campaign name is excluded on purpose — renaming it does not change the
 * message, so it should not force a fresh review.
 */
export function campaignSnapshot(campaign: {
  subject: string
  body: string
  senderAccountId: string | null
  brandId?: string
  templateId?: string | null
  dailyLimit?: number
  followUpDays?: number
  fromEmail?: string
}): string {
  return createHash('sha256')
    .update(JSON.stringify([campaign.brandId ?? null, campaign.subject, campaign.body, campaign.senderAccountId, campaign.templateId ?? null, campaign.dailyLimit ?? null, campaign.followUpDays ?? null, campaign.fromEmail ?? null]))
    .digest('hex')
}

/** Whether a campaign may dispatch right now. */
export function evaluateCampaignApproval(campaign: {
  subject: string
  body: string
  senderAccountId: string | null
  brandId?: string
  templateId?: string | null
  dailyLimit?: number
  followUpDays?: number
  fromEmail?: string
  approvedAt: Date | null
  approvedSnapshot: string | null
}): CampaignApprovalState {
  if (!campaign.approvedAt || !campaign.approvedSnapshot) {
    return {
      approved: false,
      blockedReason:
        'This campaign has not been approved. Review its content and approve it before sending.',
    }
  }
  if (campaignSnapshot(campaign) !== campaign.approvedSnapshot) {
    return {
      approved: false,
      needsReapproval: true,
      blockedReason:
        'This campaign was edited after it was approved. Review the changes and approve it again before sending.',
    }
  }
  return { approved: true }
}

/**
 * Records an approval.
 *
 * Requires a real person: the approver is stored, so "who signed this off" is
 * always answerable.
 */
export async function approveCampaign(input: {
  campaignId: string
  workspaceId: string
  approvedById: string
}): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  return prisma.$transaction(async (tx) => {
    const campaign = await tx.campaign.findFirst({ where: { id: input.campaignId, workspaceId: input.workspaceId } })
    if (!campaign || !await principalBrandAccessWithin(tx, input.approvedById, input.workspaceId, campaign.brandId)) {
      return { ok: false, status: 404, error: 'Campaign not found' }
    }
    const actor = await tx.user.findFirst({ where: { id: input.approvedById, workspaceId: input.workspaceId } })
    if (!actor || (actor.role !== 'ADMIN' && campaign.ownerId !== actor.id)) {
      return { ok: false, status: 404, error: 'Campaign not found' }
    }
    if (!campaign.subject.trim() || !campaign.body.trim()) {
      return { ok: false, status: 422, error: 'Add a subject and body before approving.' }
    }
    if (!campaign.senderAccountId) {
      return { ok: false, status: 422, error: 'Assign a sender account before approving.' }
    }
    const sender = await tx.senderAccount.findFirst({ where: { id: campaign.senderAccountId, workspaceId: input.workspaceId, brandId: campaign.brandId, isActive: true } })
    if (!sender) return { ok: false, status: 404, error: 'Sender account not found' }
    if (campaign.templateId && !await tx.emailTemplate.findFirst({ where: { id: campaign.templateId, workspaceId: input.workspaceId, brandId: campaign.brandId } })) {
      return { ok: false, status: 404, error: 'Template not found' }
    }
    await tx.campaign.update({ where: { id: campaign.id }, data: {
      approvedAt: new Date(), approvedById: input.approvedById, approvedSnapshot: campaignSnapshot(campaign),
    } })
    return { ok: true }
  })
}
