import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getUserById, getRepliesPage } from '@/lib/db'
import { Role } from '@/lib/db/types'
import { successResponse, errorResponse } from '@/lib/api/response'

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const { searchParams } = new URL(request.url)
      const page = Math.max(1, parseInt(searchParams.get('page') ?? '1', 10))
      const limit = Math.min(50, parseInt(searchParams.get('limit') ?? '20', 10))
      const skip = (page - 1) * limit

      const user = await getUserById(ctx.userId)
      if (!user) return errorResponse('User not found', 404)

      // ADMIN sees the whole workspace; USER sees only their own leads
      const ownerId = user.role === Role.ADMIN ? null : ctx.userId

      const result = await getRepliesPage(ctx.workspaceId, ownerId, skip, limit)
      if (!result) return errorResponse('Failed to fetch replies', 500)

      return successResponse({
        items: result.items,
        pagination: {
          page,
          limit,
          total: result.total,
          totalPages: Math.ceil(result.total / limit),
        },
      })
    } catch {
      return errorResponse('Failed to fetch replies', 500)
    }
  })(request)
}
