import { prisma } from './client'
import type { Plan } from '@prisma/client'

export async function getWorkspaceWithUsers(id: string) {
  try {
    return await prisma.workspace.findUnique({
      where: { id },
      include: {
        users: {
          select: {
            id: true,
            email: true,
            name: true,
            role: true,
            workspaceId: true,
            createdAt: true,
            updatedAt: true,
          },
        },
      },
    })
  } catch (error) {
    console.error('[workspaces:getWorkspaceWithUsers]', error)
    return null
  }
}

export async function updateWorkspacePlan(id: string, plan: Plan) {
  try {
    return await prisma.workspace.update({
      where: { id },
      data: { plan },
    })
  } catch (error) {
    console.error('[workspaces:updateWorkspacePlan]', error)
    return null
  }
}
