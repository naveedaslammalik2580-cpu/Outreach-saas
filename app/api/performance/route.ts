import { resolveBrandContext, scopedBrandIds } from '@/lib/server/brandAccess'
import type { NextRequest, NextResponse } from 'next/server'
import { successResponse, forbiddenResponse } from '@/lib/api/response'
import { withActor } from '@/lib/server/route'
import { performanceForWorkspace } from '@/lib/server/performance'

export const dynamic = 'force-dynamic'

/**
 * Team performance.
 *
 * An admin sees every member of their own workspace and may filter. A member
 * receives exactly their own row; asking for somebody else is refused rather
 * than silently answered with the caller's own figures.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  return withActor(async (req, actor) => {
    const params = new URL(req.url).searchParams
    const requested = params.get('userId')

    if (!actor.isAdmin && requested && requested !== actor.userId) {
      return forbiddenResponse()
    }

    const parseDate = (value: string | null): Date | null => {
      if (!value) return null
      const parsed = new Date(value)
      return Number.isNaN(parsed.getTime()) ? null : parsed
    }

    const brandIds = scopedBrandIds(await resolveBrandContext(actor, req.url))
    if (!brandIds.length) return successResponse({ rows: [], isAdminView: actor.isAdmin })
    const rows = await performanceForWorkspace(
      actor.workspaceId,
      {
        brandIds,
        from: parseDate(params.get('from')),
        to: parseDate(params.get('to')),
        campaignId: params.get('campaignId'),
        batchId: params.get('batchId'),
      },
      actor.isAdmin ? (requested ?? undefined) : actor.userId,
    )

    return successResponse({ rows, isAdminView: actor.isAdmin })
  })(request)
}
