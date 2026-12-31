import { requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import { resolveActor, ownershipScope } from '@/lib/server/authz'
import { prisma } from '@/lib/db/client'
import { getLeadReplies } from '@/lib/db/leadReplies'
import { successResponse, notFoundResponse, errorResponse } from '@/lib/api/response'

export const dynamic = 'force-dynamic'

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const params = await context.params
  return withAuth(async (_req, ctx) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const { actor } = resolved
      const lead = await prisma.lead.findFirst({
        where: { id: params.id, ...ownershipScope(actor) },
        select: { id: true, brandId: true, workspaceId: true, ownerId: true },
      })
      if (!lead || !(await requireBrandRecordAccess(actor, lead, 'Lead')).ok) return notFoundResponse('Lead')
      return successResponse(await getLeadReplies(lead.id, actor.workspaceId, actor.isAdmin ? undefined : actor.userId))
    } catch {
      return errorResponse('Failed to fetch replies', 500)
    }
  })(request)
}
