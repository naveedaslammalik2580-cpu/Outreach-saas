import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getPendingRetries, getRetriesByEmailLog } from '@/lib/db/retries'
import { successResponse, errorResponse } from '@/lib/api/response'
import { resolveActor } from '@/lib/server/authz'
import {
  requireWorkspaceAdmin,
  resolveBrandContext,
  scopedBrandIds,
} from '@/lib/server/brandAccess'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const denied = requireWorkspaceAdmin(resolved.actor)
      if (denied) return denied

      const { searchParams } = new URL(request.url)
      const emailLogId = searchParams.get('emailLogId')

      // EmailRetry has no tenant column; it is placed by the message it belongs
      // to. Both reads are therefore scoped through EmailLog, by workspace and
      // by the brands this admin may see.
      const brandCtx = await resolveBrandContext(resolved.actor, request.url)
      const scope = {
        workspaceId: resolved.actor.workspaceId,
        brandIds: scopedBrandIds(brandCtx),
      }

      const retries = emailLogId
        ? await getRetriesByEmailLog(emailLogId, scope)
        : await getPendingRetries(scope)

      return successResponse(retries)
    } catch {
      return errorResponse('Failed to fetch retries', 500)
    }
  })(request)
}
