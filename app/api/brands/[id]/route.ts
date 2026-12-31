/**
 * One brand: read, edit, archive/restore, and the guarded hard delete.
 *
 * Reading is available to anyone who may work in the brand. Every mutation is
 * admin-only — a member assigned to a brand may work in it, not reshape it.
 */
import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { resolveActor } from '@/lib/server/authz'
import { requireBrandAccess, requireWorkspaceAdmin } from '@/lib/server/brandAccess'
import {
  archiveBrand,
  countBrandRecords,
  deleteBrand,
  restoreBrand,
  updateBrand,
  setBrandDefaultSignature,
  BrandHasRecordsError,
  DuplicateBrandError,
} from '@/lib/db/brands'
import { createActivity } from '@/lib/db/activity'
import { successResponse, errorResponse, notFoundResponse } from '@/lib/api/response'
import { sanitiseString } from '@/lib/security/sanitiser'
import { BrandStatus } from '@prisma/client'
import { z } from 'zod'

export const dynamic = 'force-dynamic'

const httpUrl = z
  .string()
  .trim()
  .max(2048)
  .refine((v) => v === '' || /^https?:\/\/[^\s]+$/i.test(v), 'Enter a full http(s) URL.')

const updateBrandSchema = z.object({
  name: z.string().min(2).max(80).transform((v) => sanitiseString(v)).optional(),
  slug: z.string().max(64).optional(),
  logoUrl: httpUrl.nullable().optional(),
  websiteUrl: httpUrl.nullable().optional(),
  status: z.nativeEnum(BrandStatus).optional(),
  /**
   * The brand's default signature. `null` clears it; absent leaves it alone.
   * Applied by `setBrandDefaultSignature`, which checks that the id names an
   * active signature of this same brand before writing.
   */
  defaultSignatureId: z.string().uuid('Select a signature from this brand.').nullable().optional(),
})

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const params = await context.params
  return withAuth(async (_req, ctx: AuthContext) => {
    const resolved = await resolveActor(ctx)
    if ('error' in resolved) return resolved.error

    // Members may read a brand only if they are assigned to it. An unassigned
    // or cross-workspace id answers 404, never 403.
    const access = await requireBrandAccess(resolved.actor, params.id)
    if (!access.ok) return access.error

    if (!resolved.actor.isAdmin) return successResponse(access.value)

    const counts = await countBrandRecords(params.id)
    return successResponse({ ...access.value, counts })
  })(request)
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const params = await context.params
  return withAuth(async (_req, ctx: AuthContext) => {
    const resolved = await resolveActor(ctx)
    if ('error' in resolved) return resolved.error
    const { actor } = resolved

    const denied = requireWorkspaceAdmin(actor)
    if (denied) return denied

    try {
      const body: unknown = await request.json()
      const parsed = updateBrandSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.issues[0]?.message ?? 'Invalid input')
      }

      // The signature is written first and on its own: it is the only field
      // that must be checked against another table, and a rejected signature
      // must not leave a half-applied name or URL change behind.
      const { defaultSignatureId, ...fields } = parsed.data
      if (defaultSignatureId !== undefined) {
        const applied = await setBrandDefaultSignature(params.id, actor.workspaceId, defaultSignatureId)
        if (!applied.ok) {
          return applied.reason === 'BRAND_NOT_FOUND'
            ? notFoundResponse('Brand')
            : errorResponse('That signature is not an active signature of this brand.', 404)
        }
      }

      // updateBrand scopes by workspace itself, so an id from another tenant
      // updates nothing and reads back as not-found.
      const brand = await updateBrand(params.id, actor.workspaceId, fields)
      if (!brand) return notFoundResponse('Brand')

      await createActivity({
        action: 'BRAND_UPDATED',
        description: `Updated brand ${brand.name}`,
        userId: actor.userId,
        workspaceId: actor.workspaceId,
        brandId: brand.id,
      })

      return successResponse(brand)
    } catch (error) {
      if (error instanceof DuplicateBrandError) return errorResponse(error.message, 409)
      if (error instanceof Error && error.message.includes('required')) {
        return errorResponse(error.message, 400)
      }
      return errorResponse('Failed to update brand', 500)
    }
  })(request)
}

/**
 * Archive, restore, or — only when the brand holds nothing — hard delete.
 *
 * Archiving is the normal path and deletes nothing: history stays readable and
 * attributable, and only the right to start new work is withdrawn. A hard
 * delete is refused with the counts whenever any record exists, and the
 * database refuses it independently through the NO ACTION keys on every
 * operational child.
 */
export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const params = await context.params
  return withAuth(async (_req, ctx: AuthContext) => {
    const resolved = await resolveActor(ctx)
    if ('error' in resolved) return resolved.error
    const { actor } = resolved

    const denied = requireWorkspaceAdmin(actor)
    if (denied) return denied

    const { searchParams } = new URL(request.url)
    const mode = searchParams.get('mode') ?? 'archive'

    try {
      if (mode === 'restore') {
        const result = await restoreBrand(params.id, actor.workspaceId)
        if (result.count === 0) return notFoundResponse('Brand')
        await createActivity({
          action: 'BRAND_RESTORED',
          description: 'Restored an archived brand',
          userId: actor.userId,
          workspaceId: actor.workspaceId,
          brandId: params.id,
        })
        return successResponse({ id: params.id, status: BrandStatus.ACTIVE })
      }

      if (mode === 'delete') {
        const deleted = await deleteBrand(params.id, actor.workspaceId)
        if (!deleted.count) return notFoundResponse('Brand')
        await createActivity({
          action: 'BRAND_DELETED',
          description: 'Deleted an empty brand',
          userId: actor.userId,
          workspaceId: actor.workspaceId,
          // No brandId: the row it would reference no longer exists.
        })
        return successResponse({ id: params.id, deleted: true })
      }

      const result = await archiveBrand(params.id, actor.workspaceId)
      if (result.count === 0) return notFoundResponse('Brand')
      await createActivity({
        action: 'BRAND_ARCHIVED',
        description: 'Archived a brand; its history is retained',
        userId: actor.userId,
        workspaceId: actor.workspaceId,
        brandId: params.id,
      })
      return successResponse({ id: params.id, status: BrandStatus.ARCHIVED })
    } catch (error) {
      if (error instanceof BrandHasRecordsError) {
        return NextResponse.json(
          { success: false, error: error.message, counts: error.counts },
          { status: 409 },
        )
      }
      return errorResponse('Failed to update brand', 500)
    }
  })(request)
}
