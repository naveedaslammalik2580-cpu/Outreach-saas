import { resolveActor } from '@/lib/server/authz'
import { requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getLeadById, updateLead, deleteLead, getUserById } from '@/lib/db'
import { Role } from '@prisma/client'
import { reassignLeadOwner } from '@/lib/server/leadEmail'
import { DuplicateLeadError } from '@/lib/db/leads'
import { successResponse, errorResponse, notFoundResponse, forbiddenResponse } from '@/lib/api/response'
import { updateLeadSchema } from '@/lib/api/validation'

export const dynamic = 'force-dynamic'

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const params = await context.params
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const lead = await getLeadById(params.id)
      if (!lead) return notFoundResponse('Lead')
      const access = await requireBrandRecordAccess(resolved.actor, lead, 'Lead')
      if (!access.ok) return access.error
      const user = await getUserById(ctx.userId)
      if (!user) return errorResponse('User not found', 404)
      if (user.role === Role.USER && lead.ownerId !== ctx.userId) return notFoundResponse('Lead')
      return successResponse(lead)
    } catch {
      return errorResponse('Failed to fetch lead', 500)
    }
  })(request)
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const params = await context.params
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const existing = await getLeadById(params.id)
      if (!existing) return notFoundResponse('Lead')
      const access = await requireBrandRecordAccess(resolved.actor, existing, 'Lead')
      if (!access.ok) return access.error
      const user = await getUserById(ctx.userId)
      if (!user) return errorResponse('User not found', 404)
      if (user.role === Role.USER && existing.ownerId !== ctx.userId) return notFoundResponse('Lead')

      const rawBody = (await request.json()) as Record<string, unknown>

      // Reassignment is a distinct, admin-only operation: it must check the
      // destination owner for a conflicting address and refuse atomically,
      // rather than being folded into a general field update.
      const requestedOwner = typeof rawBody['ownerId'] === 'string' ? rawBody['ownerId'] : null
      if (requestedOwner && requestedOwner !== existing.ownerId) {
        if (user.role !== Role.ADMIN) return forbiddenResponse()
        const moved = await reassignLeadOwner({
          leadId: existing.id,
          workspaceId: ctx.workspaceId,
          newOwnerId: requestedOwner,
        })
        if (!moved.ok) return errorResponse(moved.error, moved.status)
      }

      const parsed = updateLeadSchema.safeParse(rawBody)
      if (!parsed.success) {
        return errorResponse(parsed.error.issues[0]?.message ?? 'Invalid input')
      }

      const lead = await updateLead(params.id, parsed.data)
      return successResponse(lead)
    } catch (error) {
      if (error instanceof DuplicateLeadError) return errorResponse(error.message, 409)
      return errorResponse('Failed to update lead', 500)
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
      const existing = await getLeadById(params.id)
      if (!existing) return notFoundResponse('Lead')
      const access = await requireBrandRecordAccess(resolved.actor, existing, 'Lead')
      if (!access.ok) return access.error
      const user = await getUserById(ctx.userId)
      if (!user) return errorResponse('User not found', 404)
      if (user.role === Role.USER && existing.ownerId !== ctx.userId) return notFoundResponse('Lead')

      await deleteLead(params.id)
      return successResponse({ deleted: true })
    } catch {
      return errorResponse('Failed to delete lead', 500)
    }
  })(request)
}
