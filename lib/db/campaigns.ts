import { principalBrandAccessWithin } from '@/lib/server/brandAccess'
import { prisma } from './client'
import { createActivity } from './activity'
import type { CreateCampaignInput, UpdateCampaignInput } from './types'
import type { CampaignStatus, CampaignLeadStatus } from '@prisma/client'

const SENDER_SAFE_SELECT = {
  id: true,
  email: true,
  name: true,
  warmupStatus: true,
  dailySent: true,
  dailyLimit: true,
  isActive: true,
  ownerId: true,
  workspaceId: true,
  createdAt: true,
  updatedAt: true,
} as const

export async function getCampaignById(id: string) {
  try {
    return await prisma.campaign.findUnique({
      where: { id },
      include: {
        senderAccount: { select: SENDER_SAFE_SELECT },
        template: true,
        _count: { select: { campaignLeads: true, emailLogs: true } },
      },
    })
  } catch (error) {
    console.error('[campaigns:getCampaignById]', error)
    return null
  }
}

export async function getCampaignsByOwner(ownerId: string) {
  try {
    return await prisma.campaign.findMany({
      where: { ownerId },
      include: {
        _count: { select: { campaignLeads: true, emailLogs: true } },
      },
    })
  } catch (error) {
    console.error('[campaigns:getCampaignsByOwner]', error)
    return null
  }
}

export async function getCampaignsByWorkspace(workspaceId: string) {
  try {
    return await prisma.campaign.findMany({
      where: { workspaceId },
      include: {
        owner: { select: { name: true } },
        _count: { select: { campaignLeads: true, emailLogs: true } },
      },
    })
  } catch (error) {
    console.error('[campaigns:getCampaignsByWorkspace]', error)
    return null
  }
}

/**
 * `brandIds` is the caller's *already-authorized* set, produced by
 * `listAccessibleBrandIds`. It is applied as `brandId: { in: … }`, so an empty
 * array matches nothing — which is the correct result for a member with no
 * brand assignments, and is why it is passed explicitly rather than defaulted.
 */
export async function getCampaignsPage(
  workspaceId: string,
  skip: number,
  take: number,
  brandIds: string[],
  ownerId?: string,
) {
  try {
    const where = {
      workspaceId,
      brandId: { in: brandIds },
      // Brand access and record ownership are separate checks: a member
      // assigned to a brand still sees only their own campaigns in it.
      ...(ownerId ? { ownerId } : {}),
    }
    const [items, total] = await Promise.all([
      prisma.campaign.findMany({
        where,
        skip,
        take,
        include: {
          owner: { select: { name: true } },
          _count: { select: { campaignLeads: true, emailLogs: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.campaign.count({ where }),
    ])
    return { items, total }
  } catch (error) {
    console.error('[campaigns:getCampaignsPage]', error)
    return null
  }
}

export async function createCampaign(data: CreateCampaignInput) {
  try {
    // `senderBrandId` and `templateBrandId` mirror `brandId` whenever the
    // corresponding pointer is set. They exist so the composite foreign keys
    // can stay SET NULL while still carrying the brand — see the comment on
    // Campaign.senderBrandId in prisma/schema.prisma. Writing them here, in the
    // single create path, is what keeps that mirror honest.
    return await prisma.$transaction(async tx => {
      if (!await principalBrandAccessWithin(tx, data.ownerId, data.workspaceId, data.brandId)) return null
      return tx.campaign.create({
      data: {
        ...data,
        // #39: campaign follow-ups are legacy config that never sends.
        // Force off so the stored value cannot promise a follow-up.
        followUpDays: 0,
        senderBrandId: data.senderAccountId ? data.brandId : null,
        templateBrandId: data.templateId ? data.brandId : null,
      },
    })
    })
  } catch (error) {
    console.error('[campaigns:createCampaign]', error)
    return null
  }
}

const MATERIAL_CAMPAIGN_FIELDS = [
  'subject', 'body', 'senderAccountId', 'templateId', 'dailyLimit', 'fromEmail',
] as const

export async function updateCampaign(id: string, data: UpdateCampaignInput) {
  try {
    const campaign = await prisma.campaign.findUnique({ where: { id } })
    if (!campaign) return null
    // #38: only a material edit invalidates approval. A rename/status-only
    // edit keeps it (the snapshot already excludes the name); a material
    // edit clears it in the same write as the change, so approval can never
    // survive over content nobody approved. Callers must surface the
    // cleared approval (needsReapproval) rather than implying it still sends.
    const material = MATERIAL_CAMPAIGN_FIELDS.some(
      (f) => (data as Record<string, unknown>)[f] !== undefined &&
        (data as Record<string, unknown>)[f] !== (campaign as Record<string, unknown>)[f],
    )
    return await prisma.campaign.update({ where: { id }, data: {
      ...data,
      // #39: legacy follow-up config never sends; keep it forced off.
      followUpDays: 0,
      ...(data.senderAccountId !== undefined ? { senderBrandId: data.senderAccountId ? campaign.brandId : null } : {}),
      ...(data.templateId !== undefined ? { templateBrandId: data.templateId ? campaign.brandId : null } : {}),
      ...(material ? { approvedAt: null, approvedById: null, approvedSnapshot: null } : {}),
    } })
  } catch (error) {
    console.error('[campaigns:updateCampaign]', error)
    return null
  }
}

export async function deleteCampaign(id: string) {
  try {
    return await prisma.campaign.delete({ where: { id } })
  } catch (error) {
    console.error('[campaigns:deleteCampaign]', error)
    return null
  }
}

export async function updateCampaignStatus(id: string, status: CampaignStatus) {
  try {
    const campaign = await prisma.campaign.update({
      where: { id },
      data: { status },
    })

    await createActivity({
      action: `campaign_${status.toLowerCase()}`,
      description: `Campaign status changed to ${status}`,
      userId: campaign.ownerId,
      workspaceId: campaign.workspaceId,
    })

    return campaign
  } catch (error) {
    console.error('[campaigns:updateCampaignStatus]', error)
    return null
  }
}

export async function addLeadToCampaign(campaignId: string, leadId: string) {
  try {
    const campaign = await prisma.campaign.findUnique({
      where: { id: campaignId },
      select: { brandId: true },
    })
    if (!campaign) return null

    // The lead is loaded with its brand and the two are compared here as well
    // as being enforced by the composite keys on CampaignLead. The constraint
    // is the guarantee; this is the readable refusal.
    const lead = await prisma.lead.findUnique({
      where: { id: leadId },
      select: { unsubscribed: true, brandId: true },
    })
    if (!lead || lead.unsubscribed) return null
    if (lead.brandId !== campaign.brandId) return null

    // #38: approval invalidation and enrolment are one transaction — a
    // concurrent approve cannot land between them and bless a recipient
    // set the approver never saw (the v2 snapshot also binds recipients).
    return await prisma.$transaction(async (tx) => {
      await tx.campaign.update({ where: { id: campaignId }, data: { approvedAt: null, approvedById: null, approvedSnapshot: null } })
      return tx.campaignLead.upsert({
        where: { campaignId_leadId: { campaignId, leadId } },
        update: {},
        create: { campaignId, leadId, brandId: campaign.brandId },
      })
    })
  } catch (error) {
    console.error('[campaigns:addLeadToCampaign]', error)
    return null
  }
}

export async function removeLeadFromCampaign(campaignId: string, leadId: string) {
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.campaign.update({ where: { id: campaignId }, data: { approvedAt: null, approvedById: null, approvedSnapshot: null } })
      return tx.campaignLead.delete({
        where: { campaignId_leadId: { campaignId, leadId } },
      })
    })
  } catch (error) {
    console.error('[campaigns:removeLeadFromCampaign]', error)
    return null
  }
}

export async function updateCampaignLeadStatus(
  campaignId: string,
  leadId: string,
  status: CampaignLeadStatus,
) {
  try {
    return await prisma.campaignLead.update({
      where: { campaignId_leadId: { campaignId, leadId } },
      data: { status },
    })
  } catch (error) {
    console.error('[campaigns:updateCampaignLeadStatus]', error)
    return null
  }
}
