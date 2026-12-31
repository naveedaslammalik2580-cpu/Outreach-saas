import { resolveActor } from '@/lib/server/authz'
import { requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getLeadById, getUserById, markLeadReplied } from '@/lib/db'
import { Role } from '@/lib/db/types'
import { stopSequencesForLead } from '@/lib/server/batches'
import {
  successResponse,
  errorResponse,
  notFoundResponse,
  forbiddenResponse,
} from '@/lib/api/response'

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const params = await context.params
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const lead = await getLeadById(params.id)
      if (!lead) return notFoundResponse('Lead')
      if (!(await requireBrandRecordAccess(resolved.actor, lead, 'Lead')).ok) return notFoundResponse('Lead')

      const user = await getUserById(ctx.userId)
      if (!user) return errorResponse('User not found', 404)
      if (user.role === Role.USER && lead.ownerId !== ctx.userId) return forbiddenResponse()

      const updated = await markLeadReplied(params.id)
      if (!updated) return errorResponse('Failed to mark lead as replied', 500)
      // A reply stops outreach exactly like a provider-detected reply:
      // pending steps/work/follow-ups must not chase someone who answered.
      await stopSequencesForLead(params.id, resolved.actor.workspaceId, 'LEAD_REPLIED')

      return successResponse(updated)
    } catch {
      return errorResponse('Failed to mark lead as replied', 500)
    }
  })(request)
}
