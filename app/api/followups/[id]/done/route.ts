import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { prisma, markFollowUpDone } from '@/lib/db'
import { successResponse, errorResponse, notFoundResponse, forbiddenResponse } from '@/lib/api/response'

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const existing = await prisma.followUp.findUnique({ where: { id: params.id } })
      if (!existing) return notFoundResponse('Follow-up')
      if (existing.userId !== ctx.userId) return forbiddenResponse()

      const followUp = await markFollowUpDone(params.id)
      return successResponse(followUp)
    } catch {
      return errorResponse('Failed to mark follow-up done', 500)
    }
  })(request)
}
