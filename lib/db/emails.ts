import { prisma } from './client'
import { incrementDailySent } from './senderAccounts'
import { normalizeProviderMessageId } from '@/lib/email/messageId'
import type { CreateEmailLogInput } from './types'

export async function getEmailLogById(id: string) {
  try {
    return await prisma.emailLog.findUnique({
      where: { id },
      include: {
        lead: { select: { firstName: true, lastName: true } },
        sentBy: { select: { name: true } },
      },
    })
  } catch (error) {
    console.error('[emails:getEmailLogById]', error)
    return null
  }
}

export async function getEmailLogsByLead(leadId: string) {
  try {
    return await prisma.emailLog.findMany({
      where: { leadId },
      orderBy: { createdAt: 'desc' },
    })
  } catch (error) {
    console.error('[emails:getEmailLogsByLead]', error)
    return null
  }
}

export async function getEmailLogsBySender(sentById: string) {
  try {
    return await prisma.emailLog.findMany({
      where: { sentById },
      orderBy: { createdAt: 'desc' },
    })
  } catch (error) {
    console.error('[emails:getEmailLogsBySender]', error)
    return null
  }
}

export async function getEmailLogsByCampaign(campaignId: string) {
  try {
    return await prisma.emailLog.findMany({
      where: { campaignId },
      include: {
        lead: { select: { firstName: true, lastName: true, company: true } },
      },
    })
  } catch (error) {
    console.error('[emails:getEmailLogsByCampaign]', error)
    return null
  }
}

export async function getAllEmailLogs(workspaceId: string, limit = 100) {
  try {
    return await prisma.emailLog.findMany({
      where: { sentBy: { workspaceId } },
      orderBy: { createdAt: 'desc' },
      take: limit,
    })
  } catch (error) {
    console.error('[emails:getAllEmailLogs]', error)
    return null
  }
}

export async function createEmailLog(data: CreateEmailLogInput) {
  try {
    const lead = await prisma.lead.findUnique({ where: { id: data.leadId } })
    if (!lead) return null
    if (lead.unsubscribed) {
      throw new Error('Cannot send email to unsubscribed lead')
    }

    const log = await prisma.emailLog.create({ data })

    if (data.senderAccountId) {
      await incrementDailySent(data.senderAccountId)
    }

    return log
  } catch (error) {
    if (error instanceof Error && error.message === 'Cannot send email to unsubscribed lead') {
      throw error
    }
    console.error('[emails:createEmailLog]', error)
    return null
  }
}

export async function markEmailOpened(id: string) {
  try {
    const result = await prisma.emailLog.updateMany({
      where: { id, openedAt: null },
      data: { status: 'OPENED', openedAt: new Date() },
    })
    return result.count
  } catch (error) {
    console.error('[emails:markEmailOpened]', error)
    return 0
  }
}

export async function markEmailReplied(id: string) {
  try {
    const existing = await prisma.emailLog.findUnique({
      where: { id },
      select: { openedAt: true },
    })
    if (!existing) return null

    return await prisma.emailLog.update({
      where: { id },
      data: {
        status: 'REPLIED',
        repliedAt: new Date(),
        openedAt: existing.openedAt ?? new Date(),
      },
    })
  } catch (error) {
    console.error('[emails:markEmailReplied]', error)
    return null
  }
}

export async function markEmailClicked(id: string) {
  try {
    const result = await prisma.emailLog.updateMany({
      where: { id, clickedAt: null },
      data: { status: 'CLICKED', clickedAt: new Date() },
    })
    return result.count
  } catch (error) {
    console.error('[emails:markEmailClicked]', error)
    return 0
  }
}

export async function markEmailBounced(id: string) {
  try {
    return await prisma.emailLog.update({
      where: { id },
      data: { status: 'BOUNCED', bouncedAt: new Date() },
    })
  } catch (error) {
    console.error('[emails:markEmailBounced]', error)
    return null
  }
}

export async function markEmailFailed(id: string) {
  try {
    return await prisma.emailLog.update({
      where: { id },
      data: { status: 'FAILED' },
    })
  } catch (error) {
    console.error('[emails:markEmailFailed]', error)
    return null
  }
}

export async function markEmailOpenedByProviderMessageId(providerMessageId: string) {
  const normalized = normalizeProviderMessageId(providerMessageId)
  if (!normalized) return

  try {
    const result = await prisma.emailLog.updateMany({
      where: { providerMessageId: normalized, openedAt: null },
      data: { status: 'OPENED', openedAt: new Date() },
    })

    if (result.count > 0) {
      const log = await prisma.emailLog.findFirst({
        where: { providerMessageId: normalized },
        select: { campaignId: true },
      })
      if (log?.campaignId) {
        await prisma.campaign.update({
          where: { id: log.campaignId },
          data: { opened: { increment: 1 } },
        })
      }
    }
  } catch (error) {
    console.error('[emails:markEmailOpenedByProviderMessageId]', error)
  }
}
