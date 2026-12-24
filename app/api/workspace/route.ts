import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getWorkspaceWithUsers, prisma } from '@/lib/db'
import { successResponse, errorResponse, notFoundResponse } from '@/lib/api/response'
import { updateWorkspaceSchema } from '@/lib/api/validation'
import { resolveActor, requireAdmin } from '@/lib/server/authz'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const record = await getWorkspaceWithUsers(resolved.actor.workspaceId)
      if (!record) return notFoundResponse('Workspace')
      const { emailProvider: _legacy, ...workspace } = record
      if (resolved.actor.isAdmin) return successResponse(workspace)
      // Members get the workspace itself, not the full member list with
      // everyone's email and role. Admins use this (and the members route).
      const { users: _users, ...memberView } = workspace
      return successResponse(memberView)
    } catch {
      return errorResponse('Failed to fetch workspace', 500)
    }
  })(request)
}

export async function PATCH(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const denied = requireAdmin(resolved.actor)
      if (denied) return denied
      const body: unknown = await request.json()
      const parsed = updateWorkspaceSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.errors[0]?.message ?? 'Invalid input')
      }

      const { emailProvider: _legacy, ...workspace } = await prisma.workspace.update({
        where: { id: resolved.actor.workspaceId },
        data: parsed.data,
      })

      return successResponse(workspace)
    } catch {
      return errorResponse('Failed to update workspace', 500)
    }
  })(request)
}
