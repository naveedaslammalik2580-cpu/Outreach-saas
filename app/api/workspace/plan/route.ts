import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { updateWorkspacePlan, getUserById } from '@/lib/db'
import { Role, Plan } from '@/lib/db/types'
import { successResponse, errorResponse, forbiddenResponse } from '@/lib/api/response'
import { updatePlanSchema } from '@/lib/api/validation'

export async function PATCH(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const user = await getUserById(ctx.userId)
      if (!user || user.role !== Role.ADMIN) return forbiddenResponse()

      const body: unknown = await request.json()
      const parsed = updatePlanSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.errors[0]?.message ?? 'Invalid input')
      }

      const workspace = await updateWorkspacePlan(ctx.workspaceId, parsed.data.plan as Plan)
      return successResponse(workspace)
    } catch {
      return errorResponse('Failed to update workspace plan', 500)
    }
  })(request)
}
