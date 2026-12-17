import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getTemplatesPage, createTemplate } from '@/lib/db'
import { successResponse, errorResponse } from '@/lib/api/response'
import { createTemplateSchema } from '@/lib/api/validation'
import { resolveActor } from '@/lib/server/authz'
import { TemplateSignatureError } from '@/lib/server/templateSignature'
import {
  requireBrandAccess,
  resolveBrandContext,
  scopedBrandIds,
} from '@/lib/server/brandAccess'

export const dynamic = 'force-dynamic'

const DEFAULT_LIMIT = 20

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const { searchParams } = new URL(request.url)
      const page = Math.max(1, parseInt(searchParams.get('page') ?? '1') || 1)
      const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') ?? String(DEFAULT_LIMIT)) || DEFAULT_LIMIT))
      const skip = (page - 1) * limit

      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const brandCtx = await resolveBrandContext(resolved.actor, request.url)

      // Members see their own templates. Admins see every template in the
      // selected brand(s); `?mine=1` narrows an admin to their own too, which is
      // what the send dialog asks for, so nobody sends with a colleague's copy.
      const mine = searchParams.get('mine') === '1'
      const result = await getTemplatesPage(
        resolved.actor.workspaceId,
        skip,
        limit,
        scopedBrandIds(brandCtx),
        resolved.actor.isAdmin && !mine ? undefined : resolved.actor.userId,
      )
      if (!result) return errorResponse('Failed to fetch templates', 500)

      const totalPages = Math.max(1, Math.ceil(result.total / limit))
      return successResponse({ items: result.items, pagination: { page, limit, total: result.total, totalPages } })
    } catch {
      return errorResponse('Failed to fetch templates', 500)
    }
  })(request)
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      // Authorship is not an administrative act. A member writes the copy they
      // send, so the gate here is brand access, not role: `requireBrandAccess`
      // below admits only a brand the actor is assigned to and that is still
      // active, and the row is stamped with their own id as owner. A member
      // therefore cannot create a template outside their brands, and cannot
      // create one belonging to anybody else.
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error

      const body: unknown = await request.json()
      const parsed = createTemplateSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.errors[0]?.message ?? 'Invalid input')
      }

      // A template is written in one brand's voice and is never reusable
      // across brands.
      const access = await requireBrandAccess(resolved.actor, parsed.data.brandId, {
        requireActive: true,
      })
      if (!access.ok) return access.error

      const template = await createTemplate({
        ...parsed.data,
        brandId: access.value.id,
        ownerId: resolved.actor.userId,
        workspaceId: resolved.actor.workspaceId,
      })

      if (!template) return errorResponse('Template could not be created. Check your brand access and try again.', 404)
      return successResponse(template, 201)
    } catch (error) {
      if (error instanceof TemplateSignatureError) return errorResponse(error.message, error.status)
      return errorResponse('Failed to create template', 500)
    }
  })(request)
}
