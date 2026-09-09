import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getLeadsPage, createLead, getUserById } from '@/lib/db'
import { DuplicateLeadError } from '@/lib/db/leads'
import { Stage, Role } from '@prisma/client'
import { successResponse, errorResponse } from '@/lib/api/response'
import { createLeadSchema } from '@/lib/api/validation'

// M-07: valid stage values for query-param validation
const VALID_STAGES = new Set<string>(Object.values(Stage))

const DEFAULT_LIMIT = 20

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const { searchParams } = new URL(request.url)
      const page = Math.max(1, parseInt(searchParams.get('page') ?? '1') || 1)
      const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') ?? String(DEFAULT_LIMIT)) || DEFAULT_LIMIT))
      const skip = (page - 1) * limit
      const q = searchParams.get('q') ?? undefined
      // M-07: validate stage against the enum rather than blindly casting
      const rawStage = searchParams.get('stage')
      if (rawStage && !VALID_STAGES.has(rawStage)) {
        return errorResponse(`Invalid stage value: ${rawStage}`, 400)
      }
      const stage = rawStage as Stage | undefined

      const user = await getUserById(ctx.userId)
      if (!user) return errorResponse('User not found', 404)
      const ownerId = user.role === Role.ADMIN ? undefined : ctx.userId

      const result = await getLeadsPage(ctx.workspaceId, skip, limit, q, stage, ownerId)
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
        // A member always creates leads for themselves.
        ownerId: ctx.userId,
        workspaceId: ctx.workspaceId,
      })

      return successResponse(lead, 201)
    } catch (error) {
      // Uniqueness is per owner: another member may hold this address, but this
      // member may not hold it twice.
      if (error instanceof DuplicateLeadError) return errorResponse(error.message, 409)
      return errorResponse('Failed to create lead', 500)
    }
  })(request)
}
