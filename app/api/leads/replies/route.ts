import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getRepliesPage } from '@/lib/db'
import { resolveActor, resolveTargetOwner } from '@/lib/server/authz'
import { resolveBrandContext, scopedBrandIds } from '@/lib/server/brandAccess'
import { successResponse, errorResponse } from '@/lib/api/response'
import { isDatabaseUnavailable, withDatabaseRetry } from '@/lib/db/availability'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const { searchParams } = new URL(request.url)
      const page = Math.max(1, parseInt(searchParams.get('page') ?? '1', 10))
      const limit = Math.min(50, parseInt(searchParams.get('limit') ?? '20', 10))
      const skip = (page - 1) * limit

      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const { actor } = resolved
      const requestedOwner = searchParams.get('ownerId')
      let ownerId = actor.isAdmin ? null : actor.userId
      if (requestedOwner) {
        const target = await resolveTargetOwner(actor, requestedOwner)
        if ('error' in target) return target.error
        ownerId = target.ownerId
      }
      const brandCtx = await resolveBrandContext(actor, request.url)
      const result = await withDatabaseRetry(() => getRepliesPage(
        actor.workspaceId,
        scopedBrandIds(brandCtx),
        ownerId,
        skip,
        limit,
        searchParams.get('handled') === 'true',
      ))
      if (!result) return errorResponse('Failed to fetch replies', 500)

      return successResponse({
        items: result.items,
        pagination: {
          page,
          limit,
          total: result.total,
          totalPages: Math.ceil(result.total / limit),
        },
      })
    } catch (error) {
      console.error('[api:replies]', error)
      if (isDatabaseUnavailable(error)) return errorResponse('Replies are temporarily unavailable. Please try again shortly.', 503)
      return errorResponse('Failed to fetch replies', 500)
    }
  })(request)
}
