import { prisma } from './client'
import type { CreateActivityInput } from './types'

export async function getActivityByUser(userId: string, workspaceId: string, brandIds: string[], limit = 20) {
  try {
    return await prisma.activityLog.findMany({
      where: { userId, workspaceId, brandId: { in: brandIds } },
      include: { user: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
      take: limit,
    })
  } catch (error) {
    console.error('[activity:getActivityByUser]', error)
    return null
  }
}

/**
 * The workspace activity feed, narrowed to what the caller may see.
 *
 * Rows with no brand are workspace-level events (a member was added, the plan
 * changed) and are shown to anyone who can read the feed. Brand-scoped rows are
 * filtered to the accessible set.
 */
export async function getActivityByWorkspace(
  workspaceId: string,
  brandIds: string[],
  limit = 50,
  includeWorkspaceEvents = true,
) {
  try {
    return await prisma.activityLog.findMany({
      where: {
        workspaceId,
        OR: [...(includeWorkspaceEvents ? [{ brandId: null }] : []), { brandId: { in: brandIds } }],
      },
      include: {
        user: { select: { name: true } },
        brand: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
    })
  } catch (error) {
    console.error('[activity:getActivityByWorkspace]', error)
    return null
  }
}

export async function createActivity(data: CreateActivityInput) {
  try {
    return await prisma.activityLog.create({ data })
  } catch (error) {
    console.error('[activity:createActivity]', error)
    return null
  }
}
