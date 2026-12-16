import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getAllEmailLogs, createEmailLog } from '@/lib/db'
import { successResponse, errorResponse, notFoundResponse } from '@/lib/api/response'
import { createEmailLogSchema } from '@/lib/api/validation'
import { prisma } from '@/lib/db/client'
import { resolveActor } from '@/lib/server/authz'
import {
  canAccessBrandRecord,
  listAccessibleBrandIds,
  resolveBrandContext,
  scopedBrandIds,
} from '@/lib/server/brandAccess'

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const { searchParams } = new URL(request.url)
      const limit = Math.min(500, Math.max(1, parseInt(searchParams.get('limit') ?? '100', 10) || 100))
      // M-06: accept a page param so clients can paginate without re-loading
      // the first N records on every request.
      const page = Math.max(1, parseInt(searchParams.get('page') ?? '1', 10) || 1)
      const skip = (page - 1) * limit
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const { actor } = resolved
      let sentById: string | undefined
      if (actor.isAdmin) {
        // admin: optional filter; undefined = all users in workspace
        sentById = searchParams.get('sentById') ?? undefined
      } else {
        // non-admin: always locked to self, ignore any sentById param
        sentById = undefined
      }
      const leadId = searchParams.get('leadId') ?? undefined
      // Filtered here rather than in the browser: the campaign page used to take
      // the newest emails across the workspace and discard the rest, so a
      // campaign whose mail was not among them showed an empty history.
      const campaignId = searchParams.get('campaignId') ?? undefined
      const brandCtx = await resolveBrandContext(resolved.actor, request.url)
      const logs = await getAllEmailLogs(
        actor.workspaceId,
        scopedBrandIds(brandCtx),
        limit,
        skip,
        sentById,
        leadId,
        actor.isAdmin ? undefined : actor.userId,
        campaignId,
      )
      return successResponse({ items: logs, pagination: { page, limit } })
    } catch {
      return errorResponse('Failed to fetch email logs', 500)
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
      const parsed = createEmailLogSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.errors[0]?.message ?? 'Invalid input')
      }

      // The brand follows the lead, exactly as the dispatcher does it. This
      // endpoint records a message rather than sending one, but the attribution
      // rules are the same.
      const lead = await prisma.lead.findFirst({
        where: { id: parsed.data.leadId, workspaceId: actor.workspaceId },
        select: { id: true, brandId: true, ownerId: true, workspaceId: true },
      })
      if (!lead) return notFoundResponse('Lead')

      const brandIds = await listAccessibleBrandIds(actor, { includeArchived: true })
      if (!canAccessBrandRecord(actor, brandIds, lead)) return notFoundResponse('Lead')

      const log = await createEmailLog({
        ...parsed.data,
        brandId: lead.brandId,
        scheduledAt: parsed.data.scheduledAt ? new Date(parsed.data.scheduledAt) : undefined,
        sentById: ctx.userId,
      }, actor)

      if (!log) return notFoundResponse('Email log context')

      return successResponse(log, 201)
    } catch (err) {
      if (err instanceof Error && err.message === 'Cannot send email to unsubscribed lead') {
        return errorResponse(err.message, 422)
      }
      return errorResponse('Failed to create email log', 500)
    }
  })(request)
}
