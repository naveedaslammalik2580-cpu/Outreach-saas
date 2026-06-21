import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getLeadById, getUserById, markLeadHandled } from '@/lib/db'
import { Role } from '@/lib/db/types'
import {
  successResponse,
  errorResponse,
  notFoundResponse,
  forbiddenResponse,
} from '@/lib/api/response'

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const lead = await getLeadById(params.id)
      if (!lead) return notFoundResponse('Lead')
      if (lead.workspaceId !== ctx.workspaceId) return forbiddenResponse()

      const user = await getUserById(ctx.userId)
      if (!user) return errorResponse('User not found', 404)
      if (user.role === Role.USER && lead.ownerId !== ctx.userId) return forbiddenResponse()

      const updated = await markLeadHandled(params.id)
      if (!updated) return errorResponse('Failed to mark reply as handled', 500)

      return successResponse(updated)
    } catch {
      return errorResponse('Failed to mark reply as handled', 500)
    }
  })(request)
}
