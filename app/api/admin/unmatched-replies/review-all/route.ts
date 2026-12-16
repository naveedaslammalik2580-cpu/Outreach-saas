import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { resolveActor } from '@/lib/server/authz'
import { requireWorkspaceAdmin } from '@/lib/server/brandAccess'
import { markAllUnmatchedReviewed } from '@/lib/server/unmatchedReplies'
import { successResponse, errorResponse } from '@/lib/api/response'

/**
 * Marks every unmatched message this admin can see as reviewed.
 *
 * Same guarantees as the single-row route: admin-only, a review flag and
 * nothing else, and visibility decided per row by the queue's own rule inside
 * `markAllUnmatchedReviewed` — never widened to rows the admin cannot see.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const denied = requireWorkspaceAdmin(resolved.actor)
      if (denied) return denied

      const result = await markAllUnmatchedReviewed(resolved.actor)
      return successResponse(result)
    } catch (error) {
      console.error('[api:admin/unmatched-replies:review-all]', error)
      return errorResponse('Failed to mark messages reviewed', 500)
    }
  })(request)
}
