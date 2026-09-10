import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getUnhandledReplyCount } from '@/lib/db'
import { resolveActor } from '@/lib/server/authz'
import { resolveBrandContext, scopedBrandIds } from '@/lib/server/brandAccess'
import { successResponse, errorResponse } from '@/lib/api/response'

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const { actor } = resolved
      const ownerId = actor.isAdmin ? null : actor.userId
      const brandCtx = await resolveBrandContext(actor, request.url)
      const count = await getUnhandledReplyCount(
        actor.workspaceId,
        scopedBrandIds(brandCtx),
        ownerId,
      )

      return successResponse({ count })
    } catch {
      return errorResponse('Failed to fetch reply count', 500)
    }
  })(request)
}
