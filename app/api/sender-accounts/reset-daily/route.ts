import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getUserById, createActivity, resetDailySentCounts } from '@/lib/db'
import { Role } from '@/lib/db/types'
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

      await resetDailySentCounts(ctx.workspaceId)

      await createActivity({
        action: 'daily_reset',
        description: 'Daily send counts reset for all sender accounts',
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      })

      return successResponse({ reset: true })
    } catch {
      return errorResponse('Failed to reset daily counts', 500)
    }
  })(request)
}
