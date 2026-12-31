/**
 * Brand membership: who may work in one brand.
 *
 * Admin-only throughout. A member cannot grant themselves a brand, and a
 * member cannot see who else is assigned to one.
 *
 * Revoking a membership removes future access and **deletes nothing**. The
 * member's leads, messages, replies and history in that brand stay exactly as
 * they were, still attributed to them; they simply stop being able to reach
 * them. That is the whole point of keeping membership and ownership separate.
 */
import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { resolveActor } from '@/lib/server/authz'
import { requireBrandAccess, requireWorkspaceAdmin } from '@/lib/server/brandAccess'
import { addMemberBrand, listBrandMembers, removeMemberBrand } from '@/lib/db/brands'
import { createActivity } from '@/lib/db/activity'
import { prisma } from '@/lib/db/client'
import { successResponse, errorResponse, notFoundResponse } from '@/lib/api/response'
import { z } from 'zod'

export const dynamic = 'force-dynamic'

const membershipSchema = z.object({ userId: z.string().min(1) })

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const params = await context.params
  return withAuth(async (_req, ctx: AuthContext) => {
    const resolved = await resolveActor(ctx)
    if ('error' in resolved) return resolved.error

    const denied = requireWorkspaceAdmin(resolved.actor)
    if (denied) return denied

    const access = await requireBrandAccess(resolved.actor, params.id)
    if (!access.ok) return access.error

    const members = await listBrandMembers(params.id, resolved.actor.workspaceId)
    return successResponse(
      members.map((m) => ({
        membershipId: m.id,
        assignedAt: m.createdAt,
        id: m.user.id,
        name: m.user.name,
        email: m.user.email,
        role: m.user.role,
      })),
    )
  })(request)
}

export async function POST(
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

    const access = await requireBrandAccess(actor, params.id)
    if (!access.ok) return access.error

    try {
      const body: unknown = await request.json()
      const parsed = membershipSchema.safeParse(body)
      if (!parsed.success) return errorResponse('A member id is required.')

      // The target must be a member of the admin's own workspace. A user id
      // from another tenant reads as not-found, so it cannot be probed for.
      const member = await prisma.user.findFirst({
        where: { id: parsed.data.userId, workspaceId: actor.workspaceId },
        select: { id: true, name: true, role: true },
      })
      if (!member) return notFoundResponse('Member')

      const created = await addMemberBrand({
        workspaceId: actor.workspaceId,
        userId: member.id,
        brandId: params.id,
      })

      if (!created) return errorResponse('Assignment already exists or the brand is inactive', 409)
      if (created) {
        await createActivity({
          action: 'BRAND_MEMBER_ADDED',
          description: `Assigned ${member.name} to ${access.value.name}`,
          userId: actor.userId,
          workspaceId: actor.workspaceId,
          brandId: params.id,
        })
      }

      // `created: false` means the grant already existed. Idempotent, not an
      // error: the unique index guarantees there is only ever one row.
      return successResponse({ brandId: params.id, userId: member.id, created })
    } catch {
      return errorResponse('Failed to assign member', 500)
    }
  })(request)
}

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

    const access = await requireBrandAccess(actor, params.id)
    if (!access.ok) return access.error

    const { searchParams } = new URL(request.url)
    const userId = searchParams.get('userId')
    if (!userId) return errorResponse('A member id is required.')

    const member = await prisma.user.findFirst({
      where: { id: userId, workspaceId: actor.workspaceId },
      select: { id: true, name: true },
    })
    if (!member) return notFoundResponse('Member')

    const removed = await removeMemberBrand({
      workspaceId: actor.workspaceId,
      userId: member.id,
      brandId: params.id,
    })

    if (removed) {
      await createActivity({
        action: 'BRAND_MEMBER_REMOVED',
        description: `Removed ${member.name} from ${access.value.name}. Their records were retained.`,
        userId: actor.userId,
        workspaceId: actor.workspaceId,
        brandId: params.id,
      })
    }

    return successResponse({ brandId: params.id, userId: member.id, removed })
  })(request)
}
