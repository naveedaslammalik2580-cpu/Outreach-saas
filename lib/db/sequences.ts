import { prisma } from './client'
import type { CreateSequenceInput, UpdateSequenceInput } from './types'

const CAMPAIGN_WORKSPACE = { campaign: { select: { workspaceId: true, id: true, name: true } } } as const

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

export async function getSequencesPage(workspaceId: string, skip: number, take: number) {
  try {
    const where = { campaign: { workspaceId } }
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

export async function createSequence(data: CreateSequenceInput) {
  try {
    return await prisma.followUpSequence.create({
      data,
      include: CAMPAIGN_WORKSPACE,
    })
  } catch (error) {
    console.error('[sequences:createSequence]', error)
    return null
  }
}

export async function updateSequence(id: string, data: UpdateSequenceInput) {
  try {
    return await prisma.followUpSequence.update({
      where: { id },
      data,
      include: CAMPAIGN_WORKSPACE,
    })
  } catch (error) {
    console.error('[sequences:updateSequence]', error)
    return null
  }
}

export async function deleteSequence(id: string) {
  try {
    return await prisma.followUpSequence.delete({ where: { id } })
  } catch (error) {
    console.error('[sequences:deleteSequence]', error)
    return null
  }
}
