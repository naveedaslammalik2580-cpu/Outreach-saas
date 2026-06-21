import { prisma } from './client'
import type { CreateActivityInput } from './types'

export async function getActivityByUser(userId: string, limit = 20) {
  try {
    return await prisma.activityLog.findMany({
      where: { userId },
      include: { user: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
      take: limit,
    })
  } catch (error) {
    console.error('[activity:getActivityByUser]', error)
    return null
  }
}

export async function getActivityByWorkspace(workspaceId: string, limit = 50) {
  try {
    return await prisma.activityLog.findMany({
      where: { workspaceId },
      include: { user: { select: { name: true } } },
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
