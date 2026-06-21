import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { prisma } from '@/lib/db'
import { successResponse, errorResponse, notFoundResponse, forbiddenResponse } from '@/lib/api/response'

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const log = await prisma.emailLog.findUnique({
        where: { id: params.id },
        include: {
          lead: { select: { firstName: true, lastName: true } },
          sentBy: { select: { name: true, workspaceId: true } },
        },
      })
      if (!log) return notFoundResponse('Email log')
      if (log.sentBy.workspaceId !== ctx.workspaceId) return forbiddenResponse()
      return successResponse(log)
    } catch {
      return errorResponse('Failed to fetch email log', 500)
    }
  })(request)
}
