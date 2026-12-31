import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getUserById } from '@/lib/db/users'
import { createActivity } from '@/lib/db/activity'
import { revokeInvite, InviteError } from '@/lib/db/invites'
import { successResponse, errorResponse, forbiddenResponse } from '@/lib/api/response'
import { Role } from '@/lib/db/types'

/** Revokes a pending invite; its emailed link stops working immediately. */
export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const params = await context.params
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const actor = await getUserById(ctx.userId)
      if (!actor || actor.role !== Role.ADMIN) return forbiddenResponse()

      await revokeInvite({
        adminId: actor.id,
        workspaceId: actor.workspaceId,
        inviteId: params.id,
      })

      await createActivity({
        action: 'MEMBER_INVITE_REVOKED',
        description: 'Revoked a pending workspace invite',
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      })

      return successResponse({ revoked: true })
    } catch (error) {
      if (error instanceof InviteError) return errorResponse(error.message, error.status)
      return errorResponse('Failed to revoke invite', 500)
    }
  })(request)
}
