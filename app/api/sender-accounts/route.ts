import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getSenderAccountsPage, createSenderAccount, getUserById } from '@/lib/db'
import { Role } from '@prisma/client'
import { successResponse, errorResponse, forbiddenResponse } from '@/lib/api/response'
import { createSenderAccountSchema } from '@/lib/api/validation'

const DEFAULT_LIMIT = 20

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const { searchParams } = new URL(request.url)
      const page = Math.max(1, parseInt(searchParams.get('page') ?? '1') || 1)
      const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') ?? String(DEFAULT_LIMIT)) || DEFAULT_LIMIT))
      const skip = (page - 1) * limit

      const result = await getSenderAccountsPage(ctx.workspaceId, skip, limit)
      if (!result) return errorResponse('Failed to fetch sender accounts', 500)

      const totalPages = Math.max(1, Math.ceil(result.total / limit))
      return successResponse({ items: result.items, pagination: { page, limit, total: result.total, totalPages } })
    } catch {
      return errorResponse('Failed to fetch sender accounts', 500)
    }
  })(request)
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const user = await getUserById(ctx.userId)
      if (!user) return errorResponse('User not found', 404)
      if (user.role !== Role.ADMIN) return forbiddenResponse()

      const body: unknown = await request.json()
      const parsed = createSenderAccountSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.errors[0]?.message ?? 'Invalid input')
      }

      const account = await createSenderAccount({
        ...parsed.data,
        ownerId: ctx.userId,
        workspaceId: ctx.workspaceId,
      })

      return successResponse(account, 201)
    } catch {
      return errorResponse('Failed to create sender account', 500)
    }
  })(request)
}
