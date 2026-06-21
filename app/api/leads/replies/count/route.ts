import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getUserById, getUnhandledReplyCount } from '@/lib/db'
import { Role } from '@/lib/db/types'
import { successResponse, errorResponse } from '@/lib/api/response'

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const user = await getUserById(ctx.userId)
      if (!user) return errorResponse('User not found', 404)

      const ownerId = user.role === Role.ADMIN ? null : ctx.userId
      const count = await getUnhandledReplyCount(ctx.workspaceId, ownerId)

      return successResponse({ count })
    } catch {
      return errorResponse('Failed to fetch reply count', 500)
    }
  })(request)
}
