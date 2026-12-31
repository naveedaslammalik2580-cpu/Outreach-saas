import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getUserById } from '@/lib/db/users'
import { createActivity } from '@/lib/db/activity'
import { resendInvite, InviteError } from '@/lib/db/invites'
import { deliverInvite, INVITE_EMAIL_WARNING } from '@/lib/server/inviteDelivery'
import { consumeRateLimit } from '@/lib/security/rate-limiter'
import { successResponse, errorResponse, forbiddenResponse } from '@/lib/api/response'
import { Role } from '@/lib/db/types'

/**
 * Resends a pending invite with a fresh token and expiry. The previous link
 * stops working the moment this succeeds. The token goes only into the
 * email, never into this response.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const params = await context.params
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const actor = await getUserById(ctx.userId)
      if (!actor || actor.role !== Role.ADMIN) return forbiddenResponse()

      const rl = await consumeRateLimit('invite', actor.id)
      if (!rl.allowed) return errorResponse('Too many invites sent. Try again later.', 429)

      const { invite, token } = await resendInvite({
        adminId: actor.id,
        workspaceId: actor.workspaceId,
        inviteId: params.id,
      })

      const { delivered, configured } = await deliverInvite({
        invite,
        token,
        workspaceId: actor.workspaceId,
        inviterName: actor.name,
      })

      await createActivity({
        action: 'MEMBER_INVITE_RESENT',
        description: `Re-invited ${invite.email} to the workspace`,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      })

      return successResponse({
        invite,
        emailDelivered: delivered,
        ...(delivered && configured ? {} : { warning: INVITE_EMAIL_WARNING }),
      })
    } catch (error) {
      if (error instanceof InviteError) return errorResponse(error.message, error.status)
      return errorResponse('Failed to resend invite', 500)
    }
  })(request)
}
