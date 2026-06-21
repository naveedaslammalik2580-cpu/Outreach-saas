import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getSenderAccountById, updateWarmupStatus } from '@/lib/db'
import { successResponse, errorResponse, notFoundResponse, forbiddenResponse } from '@/lib/api/response'
import { z } from 'zod'
import { WarmupStatus } from '@/lib/db/types'

const warmupSchema = z.object({ status: z.nativeEnum(WarmupStatus) })

export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const existing = await getSenderAccountById(params.id)
      if (!existing) return notFoundResponse('Sender account')
      if (existing.workspaceId !== ctx.workspaceId) return forbiddenResponse()

      const body: unknown = await request.json()
      const parsed = warmupSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.errors[0]?.message ?? 'Invalid input')
      }

      const account = await updateWarmupStatus(params.id, parsed.data.status)
      return successResponse(account)
    } catch {
      return errorResponse('Failed to update warmup status', 500)
    }
  })(request)
}
