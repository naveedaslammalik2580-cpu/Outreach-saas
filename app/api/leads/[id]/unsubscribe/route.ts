import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getLeadById, unsubscribeLead, getUserById } from '@/lib/db'
import { Role } from '@prisma/client'
import { successResponse, errorResponse, notFoundResponse, forbiddenResponse } from '@/lib/api/response'

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const existing = await getLeadById(params.id)
      if (!existing) return notFoundResponse('Lead')
      if (existing.workspaceId !== ctx.workspaceId) return forbiddenResponse()
      const user = await getUserById(ctx.userId)
      if (!user) return errorResponse('User not found', 404)
      if (user.role === Role.USER && existing.ownerId !== ctx.userId) return forbiddenResponse()

      const lead = await unsubscribeLead(params.id)
      return successResponse(lead)
    } catch {
      return errorResponse('Failed to unsubscribe lead', 500)
    }
  })(request)
}
