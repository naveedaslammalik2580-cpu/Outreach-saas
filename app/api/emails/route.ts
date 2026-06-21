import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getAllEmailLogs, createEmailLog } from '@/lib/db'
import { successResponse, errorResponse } from '@/lib/api/response'
import { createEmailLogSchema } from '@/lib/api/validation'

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const { searchParams } = new URL(request.url)
      const limit = Math.min(parseInt(searchParams.get('limit') ?? '100', 10), 500)
      const logs = await getAllEmailLogs(ctx.workspaceId, limit)
      return successResponse(logs)
    } catch {
      return errorResponse('Failed to fetch email logs', 500)
    }
  })(request)
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const body: unknown = await request.json()
      const parsed = createEmailLogSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.errors[0]?.message ?? 'Invalid input')
      }

      const log = await createEmailLog({
        ...parsed.data,
        scheduledAt: parsed.data.scheduledAt ? new Date(parsed.data.scheduledAt) : undefined,
        sentById: ctx.userId,
      })

      return successResponse(log, 201)
    } catch (err) {
      if (err instanceof Error && err.message === 'Cannot send email to unsubscribed lead') {
        return errorResponse(err.message, 422)
      }
      return errorResponse('Failed to create email log', 500)
    }
  })(request)
}
