import { prisma } from './client'
import type { CreateSequenceInput, UpdateSequenceInput } from './types'
import type { Actor } from '@/lib/server/authz'
import { principalBrandAccessWithin } from '@/lib/server/brandAccess'
import type { Prisma } from '@prisma/client'

const CAMPAIGN_WORKSPACE = { campaign: { select: { workspaceId: true, brandId: true, ownerId: true, id: true, name: true } } } as const

async function authorizeWrite(tx: Prisma.TransactionClient, campaignId: string, actor: Actor) {
  const campaign = await tx.campaign.findFirst({ where: { id: campaignId, workspaceId: actor.workspaceId } })
  const principal = await tx.user.findFirst({ where: { id: actor.userId, workspaceId: actor.workspaceId }, select: { role: true } })
  if (!campaign || !principal || (principal.role !== 'ADMIN' && campaign.ownerId !== actor.userId) ||
      !await principalBrandAccessWithin(tx, actor.userId, actor.workspaceId, campaign.brandId)) throw new Error('Sequence unavailable')
  await tx.campaign.update({ where: { id: campaignId }, data: { approvedAt: null, approvedById: null, approvedSnapshot: null } })
}

export async function getSequenceById(id: string, workspaceId: string) {
  try {
    return await prisma.followUpSequence.findFirst({
      where: { id, campaign: { workspaceId } },
      include: CAMPAIGN_WORKSPACE,
    })
  } catch (error) {
    console.error('[sequences:getSequenceById]', error)
    return null
  }
}

export async function getSequencesPage(workspaceId: string, skip: number, take: number, brandIds: string[], ownerId?: string) {
  try {
    const where = { campaign: { workspaceId, brandId: { in: brandIds }, ...(ownerId ? { ownerId } : {}) } }
    const [items, total] = await Promise.all([
      prisma.followUpSequence.findMany({
        where,
        skip,
        take,
        include: CAMPAIGN_WORKSPACE,
        orderBy: { createdAt: 'desc' },
      }),
      prisma.followUpSequence.count({ where }),
    ])
    return { items, total }
  } catch (error) {
    console.error('[sequences:getSequencesPage]', error)
    return null
  }
}

export async function createSequence(data: CreateSequenceInput, actor: Actor) {
  try {
    return await prisma.$transaction(async tx => {
    await authorizeWrite(tx, data.campaignId, actor)
    return tx.followUpSequence.create({
      data,
      include: CAMPAIGN_WORKSPACE,
    })
    })
  } catch (error) {
    console.error('[sequences:createSequence]', error)
    return null
  }
}

export async function updateSequence(id: string, data: UpdateSequenceInput, actor: Actor) {
  try {
    return await prisma.$transaction(async tx => {
    const sequence = await tx.followUpSequence.findUnique({ where: { id } })
    if (!sequence) return null
    await authorizeWrite(tx, sequence.campaignId, actor)
    return tx.followUpSequence.update({
      where: { id },
      data,
      include: CAMPAIGN_WORKSPACE,
    })
    })
  } catch (error) {
    console.error('[sequences:updateSequence]', error)
    return null
  }
}

export async function deleteSequence(id: string, actor: Actor) {
  try {
    return await prisma.$transaction(async tx => {
      const sequence = await tx.followUpSequence.findUnique({ where: { id } })
      if (!sequence) return null
      await authorizeWrite(tx, sequence.campaignId, actor)
      return tx.followUpSequence.delete({ where: { id } })
    })
  } catch (error) {
    console.error('[sequences:deleteSequence]', error)
    return null
  }
}
