import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getUserById } from '@/lib/db/users'
import { createActivity } from '@/lib/db/activity'
import {
  createOrRotateInvite,
  listPendingInvites,
  InviteError,
} from '@/lib/db/invites'
import { deliverInvite, INVITE_EMAIL_WARNING } from '@/lib/server/inviteDelivery'
import { consumeRateLimit } from '@/lib/security/rate-limiter'
import { successResponse, errorResponse, forbiddenResponse } from '@/lib/api/response'
import { z } from 'zod'
import { Role } from '@/lib/db/types'

export const dynamic = 'force-dynamic'

const inviteSchema = z.object({
  email: z.string().email(),
  role: z.nativeEnum(Role).optional().default(Role.USER),
  brandIds: z.array(z.string().min(1)).default([]),
})

async function requireAdmin(ctx: AuthContext) {
  const actor = await getUserById(ctx.userId)
  if (!actor || actor.role !== Role.ADMIN) return null
  return actor
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const actor = await requireAdmin(ctx)
      if (!actor) return forbiddenResponse()
      const invites = await listPendingInvites(actor.workspaceId)
      return successResponse(invites)
    } catch {
      return errorResponse('Failed to fetch invites', 500)
    }
  })(request)
}

/**
 * Invites a member by email. The response carries the pending invite and
 * whether the email went out — never the token or link. Only the invited
 * mailbox receives those, so nobody with an admin session can accept an
 * invite in the invitee's name.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const actor = await requireAdmin(ctx)
      if (!actor) return forbiddenResponse()

      const rl = await consumeRateLimit('invite', actor.id)
      if (!rl.allowed) return errorResponse('Too many invites sent. Try again later.', 429)

      const body: unknown = await request.json()
      const parsed = inviteSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.errors[0]?.message ?? 'Invalid input')
      }
      const { email, role, brandIds } = parsed.data

      const { invite, token, resent } = await createOrRotateInvite({
        adminId: actor.id,
        workspaceId: actor.workspaceId,
        email,
        role,
        brandIds,
      })

      const { delivered, configured } = await deliverInvite({
        invite,
        token,
        workspaceId: actor.workspaceId,
        inviterName: actor.name,
      })

      await createActivity({
        action: resent ? 'MEMBER_INVITE_RESENT' : 'MEMBER_INVITED',
        description: `${resent ? 'Re-invited' : 'Invited'} ${invite.email} to the workspace`,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      })

      return successResponse(
        {
          invite,
          resent,
          emailDelivered: delivered,
          ...(delivered && configured ? {} : { warning: INVITE_EMAIL_WARNING }),
        },
        resent ? 200 : 201,
      )
    } catch (error) {
      if (error instanceof InviteError) return errorResponse(error.message, error.status)
      return errorResponse('Failed to send invite', 500)
    }
  })(request)
}
