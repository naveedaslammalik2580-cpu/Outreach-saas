import { resolveActor } from '@/lib/server/authz'
import { requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getTemplateById, updateTemplate, deleteTemplate, getUserById } from '@/lib/db'
import { Role } from '@prisma/client'
import { successResponse, errorResponse, notFoundResponse, forbiddenResponse } from '@/lib/api/response'
import { updateTemplateSchema } from '@/lib/api/validation'

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const template = await getTemplateById(params.id)
      if (!template) return notFoundResponse('Template')
      const access = await requireBrandRecordAccess(resolved.actor, template, 'Template')
      if (!access.ok) return access.error
      return successResponse(template)
    } catch {
      return errorResponse('Failed to fetch template', 500)
    }
  })(request)
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const user = await getUserById(ctx.userId)
      if (!user) return errorResponse('User not found', 404)
      if (user.role !== Role.ADMIN) return forbiddenResponse()

      const existing = await getTemplateById(params.id)
      if (!existing) return notFoundResponse('Template')
      const access = await requireBrandRecordAccess(resolved.actor, existing, 'Template')
      if (!access.ok) return access.error

      const body: unknown = await request.json()
      const parsed = updateTemplateSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.errors[0]?.message ?? 'Invalid input')
      }

      const template = await updateTemplate(params.id, parsed.data)
      return successResponse(template)
    } catch {
      return errorResponse('Failed to update template', 500)
    }
  })(request)
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const user = await getUserById(ctx.userId)
      if (!user) return errorResponse('User not found', 404)
      if (user.role !== Role.ADMIN) return forbiddenResponse()

      const existing = await getTemplateById(params.id)
      if (!existing) return notFoundResponse('Template')
      const access = await requireBrandRecordAccess(resolved.actor, existing, 'Template')
      if (!access.ok) return access.error

      await deleteTemplate(params.id)
      return successResponse({ deleted: true })
    } catch {
      return errorResponse('Failed to delete template', 500)
    }
  })(request)
}
