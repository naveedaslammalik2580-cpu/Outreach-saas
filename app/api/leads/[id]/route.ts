import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getLeadById, updateLead, deleteLead, getUserById } from '@/lib/db'
import { Role } from '@prisma/client'
import { successResponse, errorResponse, notFoundResponse, forbiddenResponse } from '@/lib/api/response'
import { updateLeadSchema } from '@/lib/api/validation'

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const lead = await getLeadById(params.id)
      if (!lead) return notFoundResponse('Lead')
      if (lead.workspaceId !== ctx.workspaceId) return forbiddenResponse()
      const user = await getUserById(ctx.userId)
      if (!user) return errorResponse('User not found', 404)
      if (user.role === Role.USER && lead.ownerId !== ctx.userId) return forbiddenResponse()
      return successResponse(lead)
    } catch {
      return errorResponse('Failed to fetch lead', 500)
    }
  })(request)
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const existing = await getLeadById(params.id)
      if (!existing) return notFoundResponse('Lead')
      if (existing.workspaceId !== ctx.workspaceId) return forbiddenResponse()
      const user = await getUserById(ctx.userId)
      if (!user) return errorResponse('User not found', 404)
      if (user.role === Role.USER && existing.ownerId !== ctx.userId) return forbiddenResponse()

      const body: unknown = await request.json()
      const parsed = updateLeadSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.errors[0]?.message ?? 'Invalid input')
      }

      const lead = await updateLead(params.id, parsed.data)
      return successResponse(lead)
    } catch {
      return errorResponse('Failed to update lead', 500)
    }
  })(request)
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const existing = await getLeadById(params.id)
      if (!existing) return notFoundResponse('Lead')
      if (existing.workspaceId !== ctx.workspaceId) return forbiddenResponse()
      const user = await getUserById(ctx.userId)
      if (!user) return errorResponse('User not found', 404)
      if (user.role === Role.USER && existing.ownerId !== ctx.userId) return forbiddenResponse()

      await deleteLead(params.id)
      return successResponse({ deleted: true })
    } catch {
      return errorResponse('Failed to delete lead', 500)
    }
  })(request)
}
