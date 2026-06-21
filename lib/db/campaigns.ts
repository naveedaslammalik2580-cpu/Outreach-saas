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

export async function getCampaignsPage(workspaceId: string, skip: number, take: number) {
  try {
    const where = { workspaceId }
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
    return await prisma.campaign.create({ data })
  } catch (error) {
    console.error('[campaigns:createCampaign]', error)
    return null
  }
}

export async function updateCampaign(id: string, data: UpdateCampaignInput) {
  try {
    return await prisma.campaign.update({ where: { id }, data })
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
    const lead = await prisma.lead.findUnique({ where: { id: leadId } })
    if (!lead || lead.unsubscribed) return null

    return await prisma.campaignLead.upsert({
      where: { campaignId_leadId: { campaignId, leadId } },
      update: {},
      create: { campaignId, leadId },
    })
  } catch (error) {
    console.error('[campaigns:addLeadToCampaign]', error)
    return null
  }
}

export async function removeLeadFromCampaign(campaignId: string, leadId: string) {
  try {
    return await prisma.campaignLead.delete({
      where: { campaignId_leadId: { campaignId, leadId } },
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
