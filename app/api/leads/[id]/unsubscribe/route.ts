import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getLeadById, unsubscribeLead } from '@/lib/db'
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

      const lead = await unsubscribeLead(params.id)
      return successResponse(lead)
    } catch {
      return errorResponse('Failed to unsubscribe lead', 500)
    }
  })(request)
}
