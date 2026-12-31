import { resolveActor } from '@/lib/server/authz'
import { requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { prisma, deleteFollowUp } from '@/lib/db'
import { successResponse, errorResponse, notFoundResponse } from '@/lib/api/response'
import { updateFollowUpSchema } from '@/lib/api/validation'

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const params = await context.params
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const existing = await prisma.followUp.findUnique({ where: { id: params.id }, include: { lead: true } })
      if (!existing) return notFoundResponse('Follow-up')
      if (!(await requireBrandRecordAccess(resolved.actor, existing.lead, 'Follow-up')).ok) return notFoundResponse('Follow-up')

      const body: unknown = await request.json()
      const parsed = updateFollowUpSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.issues[0]?.message ?? 'Invalid input')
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
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const params = await context.params
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const existing = await prisma.followUp.findUnique({ where: { id: params.id }, include: { lead: true } })
      if (!existing) return notFoundResponse('Follow-up')
      if (!(await requireBrandRecordAccess(resolved.actor, existing.lead, 'Follow-up')).ok) return notFoundResponse('Follow-up')

      await deleteFollowUp(params.id)
      return successResponse({ deleted: true })
    } catch {
      return errorResponse('Failed to delete follow-up', 500)
    }
  })(request)
}
