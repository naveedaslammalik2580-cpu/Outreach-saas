import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { createFollowUp } from '@/lib/db'
import { successResponse, errorResponse } from '@/lib/api/response'
import { createFollowUpSchema } from '@/lib/api/validation'
import { prisma } from '@/lib/db/client'
import { resolveActor } from '@/lib/server/authz'
import { canAccessBrandRecord, listAccessibleBrandIds, resolveBrandContext, scopedBrandIds } from '@/lib/server/brandAccess'
import { notFoundResponse } from '@/lib/api/response'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const { searchParams } = new URL(request.url)
      const done = searchParams.get('done') === 'true'
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const { actor } = resolved
      const ids = scopedBrandIds(await resolveBrandContext(actor, request.url))
      const followUps = await prisma.followUp.findMany({
        where: { done, brandId: { in: ids }, lead: { workspaceId: actor.workspaceId, ...(actor.isAdmin ? {} : { ownerId: actor.userId }) } },
        include: { lead: { select: { firstName: true, lastName: true, company: true } }, brand: { select: { id: true, name: true } } },
        orderBy: { scheduledAt: 'asc' },
      })
      return successResponse(followUps)
    } catch {
      return errorResponse('Failed to fetch follow-ups', 500)
    }
  })(request)
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const { actor } = resolved

      const body: unknown = await request.json()
      const parsed = createFollowUpSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.errors[0]?.message ?? 'Invalid input')
      }

      // The brand is taken from the lead rather than the request: a follow-up
      // is part of one relationship and cannot belong to a different brand
      // than the lead it is about.
      const lead = await prisma.lead.findFirst({
        where: { id: parsed.data.leadId, workspaceId: actor.workspaceId },
        select: { id: true, brandId: true, ownerId: true, workspaceId: true },
      })
      if (!lead) return notFoundResponse('Lead')

      const brandIds = await listAccessibleBrandIds(actor, { includeArchived: true })
      if (!canAccessBrandRecord(actor, brandIds, lead)) return notFoundResponse('Lead')

      const followUp = await createFollowUp({
        ...parsed.data,
        brandId: lead.brandId,
        scheduledAt: new Date(parsed.data.scheduledAt),
        userId: ctx.userId,
      }, actor)
      if (!followUp) return notFoundResponse('Follow-up context')

      return successResponse(followUp, 201)
    } catch {
      return errorResponse('Failed to create follow-up', 500)
    }
  })(request)
}
