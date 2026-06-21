import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getUserMetrics, getAdminMetrics, getUserById } from '@/lib/db'
import { Role } from '@/lib/db/types'
import { successResponse, errorResponse } from '@/lib/api/response'

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const user = await getUserById(ctx.userId)
      if (!user) return errorResponse('User not found', 404)

      if (user.role === Role.ADMIN) {
        const metrics = await getAdminMetrics(ctx.workspaceId)
        return successResponse(metrics)
      }

      const metrics = await getUserMetrics(ctx.userId, ctx.workspaceId)
      return successResponse(metrics)
    } catch {
      return errorResponse('Failed to fetch metrics', 500)
    }
  })(request)
}
