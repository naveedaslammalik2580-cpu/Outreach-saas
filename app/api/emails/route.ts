import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getAllEmailLogs } from '@/lib/db'
import { successResponse, errorResponse } from '@/lib/api/response'
import { resolveActor } from '@/lib/server/authz'
import { resolveBrandContext, scopedBrandIds } from '@/lib/server/brandAccess'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const { searchParams } = new URL(request.url)
      const limit = Math.min(500, Math.max(1, parseInt(searchParams.get('limit') ?? '100', 10) || 100))
      // M-06: accept a page param so clients can paginate without re-loading
      // the first N records on every request.
      const page = Math.max(1, parseInt(searchParams.get('page') ?? '1', 10) || 1)
      const skip = (page - 1) * limit
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const { actor } = resolved
      let sentById: string | undefined
      if (actor.isAdmin) {
        // admin: optional filter; undefined = all users in workspace
        sentById = searchParams.get('sentById') ?? undefined
      } else {
        // non-admin: always locked to self, ignore any sentById param
        sentById = undefined
      }
      const leadId = searchParams.get('leadId') ?? undefined
      // Filtered here rather than in the browser: the campaign page used to take
      // the newest emails across the workspace and discard the rest, so a
      // campaign whose mail was not among them showed an empty history.
      const campaignId = searchParams.get('campaignId') ?? undefined
      const brandCtx = await resolveBrandContext(resolved.actor, request.url)
      const logs = await getAllEmailLogs(
        actor.workspaceId,
        scopedBrandIds(brandCtx),
        limit,
        skip,
        sentById,
        leadId,
        actor.isAdmin ? undefined : actor.userId,
        campaignId,
      )
      return successResponse({ items: logs, pagination: { page, limit } })
    } catch {
      return errorResponse('Failed to fetch email logs', 500)
    }
  })(request)
}

/**
 * Direct EmailLog creation is removed (finding #50).
 *
 * This endpoint let any authenticated user fabricate a SENT/ACCEPTED log row
 * for an accessible lead with no provider send behind it, inflating sent /
 * delivered metrics and history. Real sends are recorded by the dispatcher
 * and Gmail mailbox paths; a reply received out of band is recorded through
 * the manual-reply flow, which is marked MANUAL and counted separately.
 * 410 (not 404) so any stale client fails loudly instead of silently.
 */
export async function POST(): Promise<NextResponse> {
  return errorResponse(
    'Direct email-log creation is no longer supported. Send through a campaign, sequence or mailbox, or record an external reply instead.',
    410,
  )
}
