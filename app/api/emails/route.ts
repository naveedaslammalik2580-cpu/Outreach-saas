import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getAllEmailLogs, createEmailLog, getUserById } from '@/lib/db'
import { Role } from '@prisma/client'
import { successResponse, errorResponse } from '@/lib/api/response'
import { createEmailLogSchema } from '@/lib/api/validation'

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const { searchParams } = new URL(request.url)
      const limit = Math.min(parseInt(searchParams.get('limit') ?? '100', 10), 500)
      // M-06: accept a page param so clients can paginate without re-loading
      // the first N records on every request.
      const page = Math.max(1, parseInt(searchParams.get('page') ?? '1', 10) || 1)
      const skip = (page - 1) * limit
      const user = await getUserById(ctx.userId)
      if (!user) return errorResponse('User not found', 404)
      let sentById: string | undefined
      if (user.role === Role.ADMIN) {
        // admin: optional filter; undefined = all users in workspace
        sentById = searchParams.get('sentById') ?? undefined
      } else {
        // non-admin: always locked to self, ignore any sentById param
        sentById = ctx.userId
      }
      const leadId = searchParams.get('leadId') ?? undefined
      const logs = await getAllEmailLogs(ctx.workspaceId, limit, skip, sentById, leadId)
      return successResponse({ items: logs, pagination: { page, limit } })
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
