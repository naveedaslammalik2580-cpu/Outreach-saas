import { resolveActor } from '@/lib/server/authz'
import { resolveBrandContext, scopedBrandIds } from '@/lib/server/brandAccess'
import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getUserMetrics, getAdminMetrics } from '@/lib/db'
import { successResponse, errorResponse } from '@/lib/api/response'

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const { actor } = resolved
      const ids = scopedBrandIds(await resolveBrandContext(actor, request.url))

      if (actor.isAdmin) {
        const metrics = await getAdminMetrics(actor.workspaceId, ids)
        return successResponse(metrics)
      }

      const metrics = await getUserMetrics(actor.userId, actor.workspaceId, ids)
      return successResponse(metrics)
    } catch {
      return errorResponse('Failed to fetch metrics', 500)
    }
  })(request)
}
