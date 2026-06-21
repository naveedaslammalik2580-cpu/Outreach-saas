import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getUserById, createActivity, resetDailySentCounts } from '@/lib/db'
import { Role } from '@/lib/db/types'
import { successResponse, errorResponse, forbiddenResponse } from '@/lib/api/response'

export async function POST(request: NextRequest): Promise<NextResponse> {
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
