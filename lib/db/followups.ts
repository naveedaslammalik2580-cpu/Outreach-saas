import type { Actor } from '@/lib/server/authz'
import { principalBrandAccessWithin } from '@/lib/server/brandAccess'
import { prisma } from './client'
import { createActivity } from './activity'
import type { CreateFollowUpInput } from './types'

export async function getFollowUpsByUser(userId: string) {
  try {
    return await prisma.followUp.findMany({
      where: { userId },
      include: {
        lead: { select: { firstName: true, lastName: true, company: true } },
      },
      orderBy: { scheduledAt: 'asc' },
    })
  } catch (error) {
    console.error('[followups:getFollowUpsByUser]', error)
    return null
  }
}

export async function getPendingFollowUps(userId: string) {
  try {
    return await prisma.followUp.findMany({
      where: { userId, done: false },
      include: {
        lead: { select: { firstName: true, lastName: true, company: true } },
      },
      orderBy: { scheduledAt: 'asc' },
    })
  } catch (error) {
    console.error('[followups:getPendingFollowUps]', error)
    return null
  }
}

export async function getOverdueFollowUps(userId: string) {
  try {
    return await prisma.followUp.findMany({
      where: { userId, done: false, scheduledAt: { lt: new Date() } },
      include: {
        lead: { select: { firstName: true, lastName: true } },
      },
      orderBy: { scheduledAt: 'asc' },
    })
  } catch (error) {
    console.error('[followups:getOverdueFollowUps]', error)
    return null
  }
}

export async function createFollowUp(data: CreateFollowUpInput, actor: Actor) {
  return prisma.$transaction(async (tx) => {
    const lead = await tx.lead.findFirst({ where: { id: data.leadId, workspaceId: actor.workspaceId } })
    if (!lead || !await principalBrandAccessWithin(tx, actor.userId, actor.workspaceId, lead.brandId)) return null
    const principal = await tx.user.findFirst({ where: { id: actor.userId, workspaceId: actor.workspaceId } })
    if (!principal || (principal.role !== 'ADMIN' && lead.ownerId !== principal.id)) return null
    if (data.sequenceId && !await tx.followUpSequence.findFirst({ where: {
      id: data.sequenceId, campaign: { workspaceId: actor.workspaceId, brandId: lead.brandId, ownerId: lead.ownerId },
    } })) return null
    return tx.followUp.create({ data: { ...data, brandId: lead.brandId, userId: lead.ownerId } })
  })
}

export async function markFollowUpDone(id: string) {
  try {
    const followUp = await prisma.followUp.findUnique({
      where: { id },
      include: { user: { select: { workspaceId: true } } },
    })
    if (!followUp) return null

    const updated = await prisma.followUp.update({
      where: { id },
      data: { done: true, completedAt: new Date() },
    })

    await createActivity({
      action: 'follow_up_completed',
      description: 'Follow-up marked complete',
      userId: followUp.userId,
      workspaceId: followUp.user.workspaceId,
    })

    return updated
  } catch (error) {
    console.error('[followups:markFollowUpDone]', error)
    return null
  }
}

export async function deleteFollowUp(id: string) {
  try {
    return await prisma.followUp.delete({ where: { id } })
  } catch (error) {
    console.error('[followups:deleteFollowUp]', error)
    return null
  }
}

export async function getCompletedFollowUps(userId: string) {
  try {
    return await prisma.followUp.findMany({
      where: { userId, done: true },
      include: {
        lead: { select: { firstName: true, lastName: true, company: true } },
      },
      orderBy: { completedAt: 'desc' },
    })
  } catch (error) {
    console.error('[followups:getCompletedFollowUps]', error)
    return null
  }
}

export async function getFollowUpsByLead(leadId: string) {
  try {
    return await prisma.followUp.findMany({
      where: { leadId },
      include: {
        sequence: { select: { stepNumber: true } },
      },
    })
  } catch (error) {
    console.error('[followups:getFollowUpsByLead]', error)
    return null
  }
}
