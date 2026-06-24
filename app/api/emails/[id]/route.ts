import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { prisma, getUserById } from '@/lib/db'
import { Role } from '@prisma/client'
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
      const user = await getUserById(ctx.userId)
      if (!user) return errorResponse('User not found', 404)
      if (user.role === Role.USER && log.sentById !== ctx.userId) return forbiddenResponse()
      return successResponse(log)
    } catch {
      return errorResponse('Failed to fetch email log', 500)
    }
  })(request)
}
