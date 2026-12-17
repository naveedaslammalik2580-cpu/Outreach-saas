import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getLeadsPage, createLead } from '@/lib/db'
import { DuplicateLeadError } from '@/lib/db/leads'
import { Stage } from '@prisma/client'
import { successResponse, errorResponse } from '@/lib/api/response'
import { createLeadSchema } from '@/lib/api/validation'
import { resolveActor } from '@/lib/server/authz'
import {
  ownerFilter,
  requireBrandAccess,
  resolveBrandContext,
  scopedBrandIds,
} from '@/lib/server/brandAccess'

export const dynamic = 'force-dynamic'

// M-07: valid stage values for query-param validation
const VALID_STAGES = new Set<string>(Object.values(Stage))

const DEFAULT_LIMIT = 20

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const { searchParams } = new URL(request.url)
      const page = Math.max(1, parseInt(searchParams.get('page') ?? '1') || 1)
      const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') ?? String(DEFAULT_LIMIT)) || DEFAULT_LIMIT))
      const skip = (page - 1) * limit
      const q = searchParams.get('q') ?? undefined
      // M-07: validate stage against the enum rather than blindly casting
      const rawStage = searchParams.get('stage')
      if (rawStage && !VALID_STAGES.has(rawStage)) {
        return errorResponse(`Invalid stage value: ${rawStage}`, 400)
      }
      const stage = rawStage as Stage | undefined

      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error

      // Two independent narrowings: which brands, then whose records within
      // them. A member assigned to a brand still sees only their own leads.
      const brandCtx = await resolveBrandContext(resolved.actor, request.url)
      const brandIds = scopedBrandIds(brandCtx)
      const ownerId = ownerFilter(resolved.actor)

      const result = await getLeadsPage(resolved.actor.workspaceId, brandIds, skip, limit, q, stage, ownerId)
      if (!result) return errorResponse('Failed to fetch leads', 500)

      const totalPages = Math.max(1, Math.ceil(result.total / limit))
      return successResponse({ items: result.items, pagination: { page, limit, total: result.total, totalPages } })
    } catch {
      return errorResponse('Failed to fetch leads', 500)
    }
  })(request)
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error

      const body: unknown = await request.json()
      const parsed = createLeadSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.errors[0]?.message ?? 'Invalid input')
      }

      // The brand is required and is checked against the caller's own access
      // before anything is written. An unassigned or archived brand is refused
      // here rather than surfacing as a foreign-key error.
      const access = await requireBrandAccess(resolved.actor, parsed.data.brandId, {
        requireActive: true,
      })
      if (!access.ok) return access.error

      const lead = await createLead({
        ...parsed.data,
        brandId: access.value.id,
        // A member always creates leads for themselves.
        ownerId: resolved.actor.userId,
        workspaceId: resolved.actor.workspaceId,
      })

      return successResponse(lead, 201)
    } catch (error) {
      // Uniqueness is per owner: another member may hold this address, but this
      // member may not hold it twice.
      if (error instanceof DuplicateLeadError) return errorResponse(error.message, 409)
      return errorResponse('Failed to create lead', 500)
    }
  })(request)
}
