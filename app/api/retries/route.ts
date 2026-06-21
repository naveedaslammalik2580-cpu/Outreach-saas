import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getUserById } from '@/lib/db'
import { getPendingRetries, getRetriesByEmailLog } from '@/lib/db/retries'
import { Role } from '@/lib/db/types'
import { successResponse, errorResponse, forbiddenResponse } from '@/lib/api/response'

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const user = await getUserById(ctx.userId)
      if (!user || user.role !== Role.ADMIN) return forbiddenResponse()

      const { searchParams } = new URL(request.url)
      const emailLogId = searchParams.get('emailLogId')

      const retries = emailLogId
        ? await getRetriesByEmailLog(emailLogId)
        : await getPendingRetries()

      return successResponse(retries)
    } catch {
      return errorResponse('Failed to fetch retries', 500)
    }
  })(request)
}
