import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { prisma, deleteFollowUp } from '@/lib/db'
import { successResponse, errorResponse, notFoundResponse, forbiddenResponse } from '@/lib/api/response'
import { updateFollowUpSchema } from '@/lib/api/validation'

export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const existing = await prisma.followUp.findUnique({ where: { id: params.id } })
      if (!existing) return notFoundResponse('Follow-up')
      if (existing.userId !== ctx.userId) return forbiddenResponse()

      const body: unknown = await request.json()
      const parsed = updateFollowUpSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.errors[0]?.message ?? 'Invalid input')
      }

      const updated = await prisma.followUp.update({
        where: { id: params.id },
        data: {
          ...(parsed.data.scheduledAt && { scheduledAt: new Date(parsed.data.scheduledAt) }),
          ...(parsed.data.note !== undefined && { note: parsed.data.note }),
        },
      })

      return successResponse(updated)
    } catch {
      return errorResponse('Failed to update follow-up', 500)
    }
  })(request)
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const existing = await prisma.followUp.findUnique({ where: { id: params.id } })
      if (!existing) return notFoundResponse('Follow-up')
      if (existing.userId !== ctx.userId) return forbiddenResponse()

      await deleteFollowUp(params.id)
      return successResponse({ deleted: true })
    } catch {
      return errorResponse('Failed to delete follow-up', 500)
    }
  })(request)
}
