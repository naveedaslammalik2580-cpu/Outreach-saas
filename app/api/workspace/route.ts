import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getWorkspaceWithUsers, prisma } from '@/lib/db'
import { successResponse, errorResponse, notFoundResponse } from '@/lib/api/response'
import { updateWorkspaceSchema } from '@/lib/api/validation'

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const workspace = await getWorkspaceWithUsers(ctx.workspaceId)
      if (!workspace) return notFoundResponse('Workspace')
      return successResponse(workspace)
    } catch {
      return errorResponse('Failed to fetch workspace', 500)
    }
  })(request)
}

export async function PATCH(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const body: unknown = await request.json()
      const parsed = updateWorkspaceSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.errors[0]?.message ?? 'Invalid input')
      }

      const workspace = await prisma.workspace.update({
        where: { id: ctx.workspaceId },
        data: parsed.data,
      })

      return successResponse(workspace)
    } catch {
      return errorResponse('Failed to update workspace', 500)
    }
  })(request)
}
