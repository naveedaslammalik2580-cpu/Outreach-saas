import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getUserById, createActivity } from '@/lib/db'
import { Role } from '@/lib/db/types'
import { dispatchDueFollowUps } from '@/lib/email/followup-dispatcher'
import { successResponse, errorResponse, forbiddenResponse } from '@/lib/api/response'
import {
  BACKGROUND_JOBS_DISABLED_MESSAGE,
  isBackgroundJobsEnabled,
} from '@/lib/safety/controls'

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isBackgroundJobsEnabled()) {
    return errorResponse(BACKGROUND_JOBS_DISABLED_MESSAGE, 503)
  }

  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const user = await getUserById(ctx.userId)
      if (!user || user.role !== Role.ADMIN) return forbiddenResponse()

      const result = await dispatchDueFollowUps(ctx.workspaceId)

      await createActivity({
        action: 'followups_dispatched',
        description: `Follow-ups sent: ${result.sent} sent, ${result.failed} failed`,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      })

      return successResponse(result)
    } catch {
      return errorResponse('Failed to dispatch follow-ups', 500)
    }
  })(request)
}
