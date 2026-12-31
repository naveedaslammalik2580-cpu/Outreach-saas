import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { resolveActor } from '@/lib/server/authz'
import { requireWorkspaceAdmin } from '@/lib/server/brandAccess'
import { markUnmatchedReviewed } from '@/lib/server/unmatchedReplies'
import { successResponse, errorResponse } from '@/lib/api/response'

/**
 * Marks one unmatched message as reviewed.
 *
 * The only write this feature has. It records that a person looked at the
 * message — it does not attribute it, create a reply, touch a lead or change
 * automation, and there is deliberately no route here that could.
 *
 * Visibility is re-checked against the row inside `markUnmatchedReviewed`: an id
 * taken from a list is a request, not a permission.
 */
export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const params = await context.params
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const denied = requireWorkspaceAdmin(resolved.actor)
      if (denied) return denied

      const result = await markUnmatchedReviewed(params.id, resolved.actor)
      if (!result.ok) return errorResponse(result.error, result.status)
      return successResponse({ id: params.id, reviewed: true })
    } catch (error) {
      console.error('[api:admin/unmatched-replies:patch]', error)
      return errorResponse('Failed to mark the message reviewed', 500)
    }
  })(request)
}
