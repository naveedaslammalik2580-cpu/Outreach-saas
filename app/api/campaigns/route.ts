import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getCampaignsPage } from '@/lib/db'
import { successResponse, errorResponse } from '@/lib/api/response'
import { resolveActor } from '@/lib/server/authz'
import {
  ownerFilter,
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

/**
 * Legacy Campaigns is retired (2026-12-20): creating a campaign answers
 * 410 Gone. GET above stays read-only so old campaign history can still be
 * read; the tables are kept. Use Batches instead.
 */
export async function POST(): Promise<NextResponse> {
  return errorResponse('Campaigns are retired. Use Batches instead.', 410)
}
