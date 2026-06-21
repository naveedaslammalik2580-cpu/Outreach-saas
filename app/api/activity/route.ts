import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getActivityByWorkspace, getActivityByUser, getUserById } from '@/lib/db'
import { Role } from '@/lib/db/types'
import { successResponse, errorResponse } from '@/lib/api/response'

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const { searchParams } = new URL(request.url)
      const limit = Math.min(parseInt(searchParams.get('limit') ?? '50', 10), 200)

      const user = await getUserById(ctx.userId)
      if (!user) return errorResponse('User not found', 404)

      const activity =
        user.role === Role.ADMIN
          ? await getActivityByWorkspace(ctx.workspaceId, limit)
          : await getActivityByUser(ctx.userId, limit)

      return successResponse(activity)
    } catch {
      return errorResponse('Failed to fetch activity', 500)
    }
  })(request)
}
