import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getCampaignsPage, createCampaign } from '@/lib/db'
import { successResponse, errorResponse } from '@/lib/api/response'
import { createCampaignSchema } from '@/lib/api/validation'
import { resolveActor } from '@/lib/server/authz'
import {
  assertSameBrand,
  ownerFilter,
  requireBrandAccess,
  resolveBrandContext,
  scopedBrandIds,
} from '@/lib/server/brandAccess'

export const dynamic = 'force-dynamic'

const DEFAULT_LIMIT = 20

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const { searchParams } = new URL(request.url)
      const page = Math.max(1, parseInt(searchParams.get('page') ?? '1') || 1)
      const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') ?? String(DEFAULT_LIMIT)) || DEFAULT_LIMIT))
      const skip = (page - 1) * limit

      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const brandCtx = await resolveBrandContext(resolved.actor, request.url)

      const result = await getCampaignsPage(
        resolved.actor.workspaceId,
        skip,
        limit,
        scopedBrandIds(brandCtx),
        ownerFilter(resolved.actor),
      )
      if (!result) return errorResponse('Failed to fetch campaigns', 500)

      const totalPages = Math.max(1, Math.ceil(result.total / limit))
      return successResponse({ items: result.items, pagination: { page, limit, total: result.total, totalPages } })
    } catch {
      return errorResponse('Failed to fetch campaigns', 500)
    }
  })(request)
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error

      const body: unknown = await request.json()
      const parsed = createCampaignSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.errors[0]?.message ?? 'Invalid input')
      }

      const access = await requireBrandAccess(resolved.actor, parsed.data.brandId, {
        requireActive: true,
      })
      if (!access.ok) return access.error

      // The sender and template must belong to this campaign's brand. The
      // composite keys on Campaign reject a mismatch at write time; this is the
      // readable 404 that comes first, and it also covers the case where the
      // caller may not see the referenced record at all.
      const mismatch = await assertSameBrand(resolved.actor, access.value.id, {
        senderAccountId: parsed.data.senderAccountId ?? null,
        templateId: parsed.data.templateId ?? null,
      })
      if (mismatch) return mismatch

      const campaign = await createCampaign({
        ...parsed.data,
        brandId: access.value.id,
        ownerId: resolved.actor.userId,
        workspaceId: resolved.actor.workspaceId,
      })

      return successResponse(campaign, 201)
    } catch {
      return errorResponse('Failed to create campaign', 500)
    }
  })(request)
}
