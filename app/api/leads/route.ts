import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getLeadsPage, createLead } from '@/lib/db'
import type { Stage } from '@prisma/client'
import { successResponse, errorResponse } from '@/lib/api/response'
import { createLeadSchema } from '@/lib/api/validation'

const DEFAULT_LIMIT = 20

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const { searchParams } = new URL(request.url)
      const page = Math.max(1, parseInt(searchParams.get('page') ?? '1') || 1)
      const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') ?? String(DEFAULT_LIMIT)) || DEFAULT_LIMIT))
      const skip = (page - 1) * limit
      const q = searchParams.get('q') ?? undefined
      const stage = searchParams.get('stage') as Stage | undefined

      const result = await getLeadsPage(ctx.workspaceId, skip, limit, q, stage)
      if (!result) return errorResponse('Failed to fetch leads', 500)

      const totalPages = Math.max(1, Math.ceil(result.total / limit))
      return successResponse({ items: result.items, pagination: { page, limit, total: result.total, totalPages } })
    } catch {
      return errorResponse('Failed to fetch leads', 500)
    }
  })(request)
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const body: unknown = await request.json()
      const parsed = createLeadSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.errors[0]?.message ?? 'Invalid input')
      }

      const lead = await createLead({
        ...parsed.data,
        ownerId: ctx.userId,
        workspaceId: ctx.workspaceId,
      })

      return successResponse(lead, 201)
    } catch {
      return errorResponse('Failed to create lead', 500)
    }
  })(request)
}
