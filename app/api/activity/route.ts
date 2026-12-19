import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { successResponse, errorResponse } from '@/lib/api/response'
import { activityFeed } from '@/lib/server/activityFeed'
import { resolveActor } from '@/lib/server/authz'
import { resolveBrandContext, scopedBrandIds } from '@/lib/server/brandAccess'
import { isDatabaseUnavailable, withDatabaseRetry } from '@/lib/db/availability'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const { searchParams } = new URL(request.url)
      const limit = Math.min(Math.max(1, parseInt(searchParams.get('limit') ?? '50', 10) || 50), 200)

      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const { actor } = resolved
      const brandCtx = await resolveBrandContext(actor, request.url)

      // Sends, opens, bounces and replies from the tables that record them, plus
      // logged workspace events. Admins: the whole workspace; members: their own.
      const activity = await withDatabaseRetry(() => activityFeed(actor, scopedBrandIds(brandCtx), {
        limit,
        // Brandless workspace events belong in the "All brands" view only.
        includeWorkspaceEvents: !brandCtx.requestedBrandId,
      }))

      return successResponse(activity)
    } catch (error) {
      console.error('[api:activity]', error)
      if (isDatabaseUnavailable(error)) return errorResponse('Activity is temporarily unavailable. Please try again shortly.', 503)
      return errorResponse('Failed to fetch activity', 500)
    }
  })(request)
}
