import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getSequencesPage, createSequence, prisma } from '@/lib/db'
import { successResponse, errorResponse, notFoundResponse } from '@/lib/api/response'
import { createSequenceSchema } from '@/lib/api/validation'

const DEFAULT_LIMIT = 20

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const { searchParams } = new URL(request.url)
      const page = Math.max(1, parseInt(searchParams.get('page') ?? '1') || 1)
      const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') ?? String(DEFAULT_LIMIT)) || DEFAULT_LIMIT))
      const skip = (page - 1) * limit

      const result = await getSequencesPage(ctx.workspaceId, skip, limit)
      if (!result) return errorResponse('Failed to fetch sequences', 500)

      const totalPages = Math.max(1, Math.ceil(result.total / limit))
      return successResponse({ items: result.items, pagination: { page, limit, total: result.total, totalPages } })
    } catch {
      return errorResponse('Failed to fetch sequences', 500)
    }
  })(request)
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const body: unknown = await request.json()
      const parsed = createSequenceSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.errors[0]?.message ?? 'Invalid input')
      }

      // Verify the campaign belongs to the caller's workspace before creating
      const campaign = await prisma.campaign.findFirst({
        where: { id: parsed.data.campaignId, workspaceId: ctx.workspaceId },
      })
      if (!campaign) return notFoundResponse('Campaign')

      const sequence = await createSequence(parsed.data)
      if (!sequence) return errorResponse('Failed to create sequence', 500)

      return successResponse(sequence, 201)
    } catch {
      return errorResponse('Failed to create sequence', 500)
    }
  })(request)
}
