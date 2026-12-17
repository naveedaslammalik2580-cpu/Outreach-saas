import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { resolveActor } from '@/lib/server/authz'
import { requireWorkspaceAdmin } from '@/lib/server/brandAccess'
import { listUnmatchedReplies } from '@/lib/server/unmatchedReplies'
import { successResponse, errorResponse } from '@/lib/api/response'

export const dynamic = 'force-dynamic'

/**
 * Inbound mail that could not be attached to a conversation, for review.
 *
 * Admin-only, and scoped per row by `listUnmatchedReplies` — see that module for
 * why the usual workspace filter cannot be applied here and what replaces it.
 * Read-only: nothing on this path attributes a reply or changes a lead.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      // 403, not 404: reviewing inbound mail is an operation no member may
      // perform at all, so refusing it reveals nothing about what exists.
      const denied = requireWorkspaceAdmin(resolved.actor)
      if (denied) return denied

      const { searchParams } = new URL(request.url)
      const page = Math.max(1, parseInt(searchParams.get('page') ?? '1', 10) || 1)
      const limit = Math.min(50, Math.max(1, parseInt(searchParams.get('limit') ?? '20', 10) || 20))

      const result = await listUnmatchedReplies(resolved.actor, {
        page,
        limit,
        includeReviewed: searchParams.get('includeReviewed') === 'true',
      })
      return successResponse(result)
    } catch (error) {
      console.error('[api:admin/unmatched-replies]', error)
      return errorResponse('Failed to load unmatched replies', 500)
    }
  })(request)
}
