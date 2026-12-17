/**
 * Brand collection.
 *
 * GET  — every brand the caller may see. Admins get the whole workspace with
 *        record counts; members get exactly their assignments.
 * POST — admin only. Creating a brand is a workspace-shaping act.
 */
import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { resolveActor } from '@/lib/server/authz'
import {
  listAccessibleBrands,
  requireWorkspaceAdmin,
} from '@/lib/server/brandAccess'
import { createBrand, listWorkspaceBrands, DuplicateBrandError } from '@/lib/db/brands'
import { createActivity } from '@/lib/db/activity'
import { successResponse, errorResponse } from '@/lib/api/response'
import { prisma } from '@/lib/db/client'
import { sanitiseString } from '@/lib/security/sanitiser'
import { z } from 'zod'

export const dynamic = 'force-dynamic'

const httpUrl = z
  .string()
  .trim()
  .max(2048)
  .refine(
    (v) => v === '' || /^https:\/\/[^\s]+$/i.test(v) || /^http:\/\/[^\s]+$/i.test(v),
    'Enter a full http(s) URL.',
  )

const createBrandSchema = z.object({
  name: z.string().min(2).max(80).transform((v) => sanitiseString(v)),
  slug: z.string().max(64).optional(),
  logoUrl: httpUrl.optional(),
  websiteUrl: httpUrl.optional(),
})

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    const resolved = await resolveActor(ctx)
    if ('error' in resolved) return resolved.error
    const { actor } = resolved

    try {
      // `?view=summary` is what the app loads on every page refresh to fill the
      // brand selector. It needs no record counts, so it skips the four
      // per-brand `_count` subqueries (one of them over every lead) and runs one
      // indexed select. Access is decided exactly as for the full view.
      if (request.nextUrl.searchParams.get('view') === 'summary') {
        if (actor.isAdmin) {
          const brands = await prisma.brand.findMany({
            where: { workspaceId: actor.workspaceId },
            orderBy: [{ status: 'asc' }, { name: 'asc' }],
            select: { id: true, name: true, slug: true, status: true, logoUrl: true, websiteUrl: true, createdAt: true, defaultSignatureId: true },
          })
          return successResponse(brands)
        }
        return successResponse(await listAccessibleBrands(actor))
      }

      if (actor.isAdmin) {
        // Admins get the management view, with the counts that decide whether a
        // brand can be deleted or must be archived.
        const brands = await listWorkspaceBrands(actor.workspaceId)
        return successResponse(
          brands.map((b) => ({
            id: b.id,
            name: b.name,
            slug: b.slug,
            status: b.status,
            logoUrl: b.logoUrl,
            websiteUrl: b.websiteUrl,
            createdAt: b.createdAt,
            counts: {
              members: b._count.memberships,
              leads: b._count.leads,
              campaigns: b._count.campaigns,
              senderAccounts: b._count.senderAccounts,
            },
          })),
        )
      }

      // Members get only their assignments, and no workspace-wide counts.
      const brands = await listAccessibleBrands(actor)
      return successResponse(brands)
    } catch {
      return errorResponse('Failed to fetch brands', 500)
    }
  })(request)
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    const resolved = await resolveActor(ctx)
    if ('error' in resolved) return resolved.error
    const { actor } = resolved

    const denied = requireWorkspaceAdmin(actor)
    if (denied) return denied

    try {
      const body: unknown = await request.json()
      const parsed = createBrandSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.errors[0]?.message ?? 'Invalid input')
      }

      const brand = await createBrand({
        // The workspace comes from the actor's own row, never from the body.
        workspaceId: actor.workspaceId,
        name: parsed.data.name,
        slug: parsed.data.slug,
        logoUrl: parsed.data.logoUrl ?? null,
        websiteUrl: parsed.data.websiteUrl ?? null,
      })

      await createActivity({
        action: 'BRAND_CREATED',
        description: `Created brand ${brand.name}`,
        userId: actor.userId,
        workspaceId: actor.workspaceId,
        brandId: brand.id,
      })

      return successResponse(brand, 201)
    } catch (error) {
      if (error instanceof DuplicateBrandError) return errorResponse(error.message, 409)
      if (error instanceof Error && error.message.includes('required')) {
        return errorResponse(error.message, 400)
      }
      return errorResponse('Failed to create brand', 500)
    }
  })(request)
}
