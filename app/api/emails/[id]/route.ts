import { resolveActor } from '@/lib/server/authz'
import { requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { prisma } from '@/lib/db'
import { successResponse, errorResponse, notFoundResponse } from '@/lib/api/response'

export const dynamic = 'force-dynamic'

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const params = await context.params
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const log = await prisma.emailLog.findUnique({
        where: { id: params.id },
        include: {
          lead: { select: { firstName: true, lastName: true } },
          sentBy: { select: { name: true, workspaceId: true } },
        },
      })
      if (!log) return notFoundResponse('Email log')
      if (!(await requireBrandRecordAccess(resolved.actor, { ...log, ownerId: log.ownerId ?? log.sentById }, 'Email log')).ok) return notFoundResponse('Email log')
      return successResponse(log)
    } catch {
      return errorResponse('Failed to fetch email log', 500)
    }
  })(request)
}
