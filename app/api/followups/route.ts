import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getPendingFollowUps, getCompletedFollowUps, createFollowUp } from '@/lib/db'
import { successResponse, errorResponse } from '@/lib/api/response'
import { createFollowUpSchema } from '@/lib/api/validation'

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const { searchParams } = new URL(request.url)
      const done = searchParams.get('done') === 'true'
      const followUps = done
        ? await getCompletedFollowUps(ctx.userId)
        : await getPendingFollowUps(ctx.userId)
      return successResponse(followUps)
    } catch {
      return errorResponse('Failed to fetch follow-ups', 500)
    }
  })(request)
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const body: unknown = await request.json()
      const parsed = createFollowUpSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.errors[0]?.message ?? 'Invalid input')
      }

      const followUp = await createFollowUp({
        ...parsed.data,
        scheduledAt: new Date(parsed.data.scheduledAt),
        userId: ctx.userId,
      })

      return successResponse(followUp, 201)
    } catch {
      return errorResponse('Failed to create follow-up', 500)
    }
  })(request)
}
