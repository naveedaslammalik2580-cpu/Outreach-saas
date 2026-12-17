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
export interface CampaignSnapshotInput {
  subject: string
  body: string
  senderAccountId: string | null
  brandId?: string
  templateId?: string | null
  dailyLimit?: number
  followUpDays?: number
  fromEmail?: string
  /** #38: sorted enrolled lead ids — the recipient set the approver saw. */
  recipientLeadIds?: string[]
  /** #38: resolved sender identity (name + email), not just its id. */
  senderIdentity?: string | null
  /** #38: workspace sending provider at approval time. */
  emailProvider?: string | null
}

export function campaignSnapshot(campaign: CampaignSnapshotInput): string {
  // v2 binds recipients, sender identity and provider. Existing v1 approvals
  // will not match and require one re-approval — deliberate and fail-closed.
  return createHash('sha256')
    .update(JSON.stringify([
      'v2',
      campaign.brandId ?? null, campaign.subject, campaign.body, campaign.senderAccountId,
      campaign.templateId ?? null, campaign.dailyLimit ?? null, campaign.followUpDays ?? null,
      campaign.fromEmail ?? null,
      [...(campaign.recipientLeadIds ?? [])].sort(),
      campaign.senderIdentity ?? null,
      campaign.emailProvider ?? null,
    ]))
    .digest('hex')
}

/** Loads the extra approval inputs and stamps the snapshot. Shared by approve + dispatch checks. */
type SnapshotReader = {
  campaignLead: { findMany(args: unknown): Promise<Array<{ leadId: string }>> }
  senderAccount: { findUnique(args: unknown): Promise<{ name: string; email: string } | null> }
  workspace: { findUnique(args: unknown): Promise<{ emailProvider: string | null } | null> }
}

export async function campaignSnapshotFor(
  tx: SnapshotReader,
  campaign: CampaignSnapshotInput & { id: string; workspaceId: string },
): Promise<string> {
  const [leads, sender, workspace] = await Promise.all([
    tx.campaignLead.findMany({ where: { campaignId: campaign.id }, select: { leadId: true } }),
    campaign.senderAccountId
      ? tx.senderAccount.findUnique({ where: { id: campaign.senderAccountId }, select: { name: true, email: true } })
      : Promise.resolve(null),
    tx.workspace.findUnique({ where: { id: campaign.workspaceId }, select: { emailProvider: true } }),
  ])
  return campaignSnapshot({
    ...campaign,
    recipientLeadIds: leads.map((l) => l.leadId),
    senderIdentity: sender ? `${sender.name} <${sender.email}>` : null,
    emailProvider: workspace?.emailProvider ?? null,
  })
}

/** Whether a campaign may dispatch right now. */
export function evaluateCampaignApproval(
  campaign: CampaignSnapshotInput & {
    approvedAt: Date | null
    approvedSnapshot: string | null
  },
  /** Precomputed v2 snapshot (see campaignSnapshotFor) when recipients/provider must be bound. */
  currentSnapshot?: string,
): CampaignApprovalState {
  if (!campaign.approvedAt || !campaign.approvedSnapshot) {
    return {
      approved: false,
      blockedReason:
        'This campaign has not been approved. Review its content and approve it before sending.',
    }
  }
  if ((currentSnapshot ?? campaignSnapshot(campaign)) !== campaign.approvedSnapshot) {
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
      approvedAt: new Date(), approvedById: input.approvedById,
      approvedSnapshot: await campaignSnapshotFor(tx, campaign),
    } })
    return { ok: true }
  })
}
