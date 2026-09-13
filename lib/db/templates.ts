import { principalBrandAccessWithin } from '@/lib/server/brandAccess'
import { prisma } from './client'
import type { CreateTemplateInput, UpdateTemplateInput } from './types'

export async function getTemplateById(id: string) {
  try {
    return await prisma.emailTemplate.findUnique({ where: { id } })
  } catch (error) {
    console.error('[templates:getTemplateById]', error)
    return null
  }
}

export async function getTemplatesByOwner(ownerId: string) {
  try {
    return await prisma.emailTemplate.findMany({ where: { ownerId } })
  } catch (error) {
    console.error('[templates:getTemplatesByOwner]', error)
    return null
  }
}

export async function getTemplatesByWorkspace(workspaceId: string) {
  try {
    return await prisma.emailTemplate.findMany({ where: { workspaceId } })
  } catch (error) {
    console.error('[templates:getTemplatesByWorkspace]', error)
    return null
  }
}

/**
 * `brandIds` is the caller's *already-authorized* set, produced by
 * `listAccessibleBrandIds`. It is applied as `brandId: { in: … }`, so an empty
 * array matches nothing — which is the correct result for a member with no
 * brand assignments, and is why it is passed explicitly rather than defaulted.
 */
export async function getTemplatesPage(
  workspaceId: string,
  skip: number,
  take: number,
  brandIds: string[],
  ownerId?: string,
) {
  try {
    const where = { workspaceId, brandId: { in: brandIds }, ...(ownerId ? { ownerId } : {}) }
    const [items, total] = await Promise.all([
      prisma.emailTemplate.findMany({
        where,
        skip,
        take,
        orderBy: { createdAt: 'desc' },
      }),
      prisma.emailTemplate.count({ where }),
    ])
    return { items, total }
  } catch (error) {
    console.error('[templates:getTemplatesPage]', error)
    return null
  }
}

export async function createTemplate(data: CreateTemplateInput) {
  try {
    return await prisma.$transaction(async tx => {
      if (!await principalBrandAccessWithin(tx, data.ownerId, data.workspaceId, data.brandId)) return null
      return tx.emailTemplate.create({ data })
    })
  } catch (error) {
    console.error('[templates:createTemplate]', error)
    return null
  }
}

export async function updateTemplate(id: string, data: UpdateTemplateInput) {
  try {
    return await prisma.emailTemplate.update({ where: { id }, data })
  } catch (error) {
    console.error('[templates:updateTemplate]', error)
    return null
  }
}

export async function deleteTemplate(id: string) {
  try {
    return await prisma.emailTemplate.delete({ where: { id } })
  } catch (error) {
    console.error('[templates:deleteTemplate]', error)
    return null
  }
}
