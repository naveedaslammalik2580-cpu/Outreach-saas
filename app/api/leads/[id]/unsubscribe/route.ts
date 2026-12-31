import { resolveActor } from '@/lib/server/authz'
import { requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getLeadById, unsubscribeLead, getUserById } from '@/lib/db'
import { Role } from '@prisma/client'
import { successResponse, errorResponse, notFoundResponse, forbiddenResponse } from '@/lib/api/response'

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const params = await context.params
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const existing = await getLeadById(params.id)
      if (!existing) return notFoundResponse('Lead')
      if (!(await requireBrandRecordAccess(resolved.actor, existing, 'Lead')).ok) return notFoundResponse('Lead')
      const user = await getUserById(ctx.userId)
      if (!user) return errorResponse('User not found', 404)
      if (user.role === Role.USER && existing.ownerId !== ctx.userId) return forbiddenResponse()

      const lead = await unsubscribeLead(params.id)
      if (!lead) return notFoundResponse('Lead')
      return successResponse(lead)
    } catch {
      return errorResponse('Failed to unsubscribe lead', 500)
    }
  })(request)
}
