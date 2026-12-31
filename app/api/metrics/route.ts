import { resolveActor } from '@/lib/server/authz'
import { resolveBrandContext, scopedBrandIds } from '@/lib/server/brandAccess'
import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getUserMetrics, getAdminMetrics, getAdminOverview } from '@/lib/db'
import { successResponse, errorResponse } from '@/lib/api/response'
import { isDatabaseUnavailable, withDatabaseRetry } from '@/lib/db/availability'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const { actor } = resolved
      const ids = scopedBrandIds(await resolveBrandContext(actor, request.url))

      if (actor.isAdmin) {
        const readMetrics = new URL(request.url).searchParams.get('view') === 'overview'
          ? getAdminOverview
          : getAdminMetrics
        const metrics = await withDatabaseRetry(() => readMetrics(actor.workspaceId, ids))
        return successResponse(metrics)
      }

      const metrics = await withDatabaseRetry(() => getUserMetrics(actor.userId, actor.workspaceId, ids))
      return successResponse(metrics)
    } catch (error) {
      // This used to be a bare `catch {}`. Every failure — a pool timeout, a
      // dropped connection, a genuine bug — collapsed into the same opaque
      // "Failed to fetch metrics" with nothing written anywhere, which is why
      // the dashboard error could not be diagnosed from the logs at all. The
      // cause is now recorded server-side; the response body stays generic so
      // no internal detail reaches the browser.
      console.error('[api:metrics]', error)

      // An unreachable or overloaded database is a temporary condition, not a
      // broken endpoint, and is reported as such — the same distinction login
      // and registration already make.
      if (isDatabaseUnavailable(error)) {
        return errorResponse('Metrics are temporarily unavailable. Please try again shortly.', 503)
      }
      return errorResponse('Failed to fetch metrics', 500)
    }
  })(request)
}
