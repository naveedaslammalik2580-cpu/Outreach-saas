import { resolveActor } from '@/lib/server/authz'
import { requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getTemplateById, updateTemplate, deleteTemplate } from '@/lib/db'
import { successResponse, errorResponse, notFoundResponse } from '@/lib/api/response'
import { updateTemplateSchema } from '@/lib/api/validation'
import { TemplateSignatureError } from '@/lib/server/templateSignature'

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
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const params = await context.params
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error

      const existing = await getTemplateById(params.id)
      if (!existing) return notFoundResponse('Template')
      // `requireActive` on the edit path only: an archived brand keeps its
      // history readable but must not accept new work, and rewriting the copy
      // that goes out under its name is new work. Deleting stays available so an
      // archived brand's leftovers can still be cleared out.
      const access = await requireBrandRecordAccess(resolved.actor, existing, 'Template', {
        requireActive: true,
      })
      if (!access.ok) return access.error

      const body: unknown = await request.json()
      const parsed = updateTemplateSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.issues[0]?.message ?? 'Invalid input')
      }

      const template = await updateTemplate(params.id, parsed.data, resolved.actor)
      if (!template) return notFoundResponse('Template')
      return successResponse(template)
    } catch (error) {
      if (error instanceof TemplateSignatureError) return errorResponse(error.message, error.status)
      return errorResponse('Failed to update template', 500)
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
