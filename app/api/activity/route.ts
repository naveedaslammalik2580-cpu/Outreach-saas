import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getActivityByWorkspace, getActivityByUser } from '@/lib/db'
import { successResponse, errorResponse } from '@/lib/api/response'
import { resolveActor } from '@/lib/server/authz'
import { resolveBrandContext, scopedBrandIds } from '@/lib/server/brandAccess'

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const { searchParams } = new URL(request.url)
      const limit = Math.min(parseInt(searchParams.get('limit') ?? '50', 10), 200)

      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const { actor } = resolved
      const brandCtx = await resolveBrandContext(actor, request.url)

      const activity = actor.isAdmin
        ? await getActivityByWorkspace(actor.workspaceId, scopedBrandIds(brandCtx), limit, !brandCtx.requestedBrandId)
        : await getActivityByUser(actor.userId, actor.workspaceId, scopedBrandIds(brandCtx), limit)

      return successResponse(activity)
    } catch {
      return errorResponse('Failed to fetch activity', 500)
    }
  })(request)
}
