import { prisma } from './client'
import type { Actor } from '@/lib/server/authz'
import { principalBrandAccessWithin } from '@/lib/server/brandAccess'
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

// M-06 / L-05: add skip so callers can paginate through logs without
// reloading from the beginning each time.
export async function getAllEmailLogs(
  workspaceId: string,
  brandIds: string[],
  limit = 100,
  skip = 0,
  sentById?: string,
  leadId?: string,
  ownerId?: string,
) {
  try {
    return await prisma.emailLog.findMany({
      where: {
        workspaceId,
        brandId: { in: brandIds },
        ...(sentById && { sentById }),
        ...(leadId && { leadId }),
        ...(ownerId ? { OR: [{ ownerId }, { ownerId: null, sentById: ownerId }] } : {}),
      },
      include: {
        sentBy: { select: { name: true } },
        brand: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
      skip,
    })
  } catch (error) {
    console.error('[emails:getAllEmailLogs]', error)
    return null
  }
}

export async function createEmailLog(data: CreateEmailLogInput, actor: Actor) {
  return prisma.$transaction(async (tx) => {
    const lead = await tx.lead.findFirst({ where: { id: data.leadId, workspaceId: actor.workspaceId } })
    if (!lead || !await principalBrandAccessWithin(tx, actor.userId, actor.workspaceId, lead.brandId)) return null
    const principal = await tx.user.findFirst({ where: { id: actor.userId, workspaceId: actor.workspaceId } })
    if (!principal || (principal.role !== 'ADMIN' && lead.ownerId !== principal.id)) return null
    if (lead.unsubscribed) throw new Error('Cannot send email to unsubscribed lead')
    if (data.senderAccountId && !await tx.senderAccount.findFirst({
      where: { id: data.senderAccountId, workspaceId: actor.workspaceId, brandId: lead.brandId, ownerId: lead.ownerId },
    })) return null
    if (data.campaignId && !await tx.campaign.findFirst({
      where: { id: data.campaignId, workspaceId: actor.workspaceId, brandId: lead.brandId, ownerId: lead.ownerId },
    })) return null
    return tx.emailLog.create({ data: {
      ...data, to: lead.email, brandId: lead.brandId, workspaceId: actor.workspaceId,
      ownerId: lead.ownerId, sentById: lead.ownerId,
      actingUserId: principal.id === lead.ownerId ? null : principal.id,
    } })
  })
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
    // C-09: wrap the three writes in a single transaction to prevent double-counting.
    // Previously: updateMany → findFirst → campaign.update ran as separate operations.
    // Under concurrent webhook delivery the same open event could increment the
    // campaign counter twice if two requests raced past the updateMany guard.
    await prisma.$transaction(async (tx) => {
      const result = await tx.emailLog.updateMany({
        where: { providerMessageId: normalized, openedAt: null },
        data: { status: 'OPENED', openedAt: new Date() },
      })

      if (result.count > 0) {
        const log = await tx.emailLog.findFirst({
          where: { providerMessageId: normalized },
          select: { campaignId: true },
        })
        if (log?.campaignId) {
          await tx.campaign.update({
            where: { id: log.campaignId },
            data: { opened: { increment: 1 } },
          })
        }
      }
    })
  } catch (error) {
    console.error('[emails:markEmailOpenedByProviderMessageId]', error)
  }
}
