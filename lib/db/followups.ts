import type { Actor } from '@/lib/server/authz'
import { principalBrandAccessWithin } from '@/lib/server/brandAccess'
import { prisma } from './client'
import { createActivity } from './activity'
import type { CreateFollowUpInput } from './types'

export async function createFollowUp(data: CreateFollowUpInput, actor: Actor) {
  return prisma.$transaction(async (tx) => {
    const lead = await tx.lead.findFirst({ where: { id: data.leadId, workspaceId: actor.workspaceId } })
    if (!lead || !await principalBrandAccessWithin(tx, actor.userId, actor.workspaceId, lead.brandId)) return null
    const principal = await tx.user.findFirst({ where: { id: actor.userId, workspaceId: actor.workspaceId } })
    if (!principal || (principal.role !== 'ADMIN' && lead.ownerId !== principal.id)) return null
    return tx.followUp.create({ data: {
      leadId: lead.id, scheduledAt: data.scheduledAt, note: data.note,
      brandId: lead.brandId, userId: lead.ownerId,
    } })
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
