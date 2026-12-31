import { resolveActor } from '@/lib/server/authz'
import { requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { prisma, markFollowUpDone } from '@/lib/db'
import { successResponse, errorResponse, notFoundResponse } from '@/lib/api/response'

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const params = await context.params
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const existing = await prisma.followUp.findUnique({ where: { id: params.id }, include: { lead: true } })
      if (!existing) return notFoundResponse('Follow-up')
      if (!(await requireBrandRecordAccess(resolved.actor, existing.lead, 'Follow-up')).ok) return notFoundResponse('Follow-up')

      const followUp = await markFollowUpDone(params.id)
      return successResponse(followUp)
    } catch {
      return errorResponse('Failed to mark follow-up done', 500)
    }
  })(request)
}
