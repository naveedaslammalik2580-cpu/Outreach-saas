import type { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db/client'
import { deleteUser, UserHasHistoryError } from '@/lib/db/users'
import { createActivity } from '@/lib/db/activity'
import {
  successResponse,
  errorResponse,
  notFoundResponse,
  forbiddenResponse,
} from '@/lib/api/response'
import { withActor } from '@/lib/server/route'

/**
 * Removes a member from the admin's workspace.
 *
 * Admin-only. An admin cannot remove themselves, which also guarantees the
 * workspace keeps at least one admin. A member who still owns outreach history
 * is refused (409) rather than having that history silently deleted — see
 * `UserHasHistoryError`.
 */
export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const params = await context.params
  return withActor(async (_req, actor) => {
    if (!actor.isAdmin) return forbiddenResponse()
    if (params.id === actor.userId) return errorResponse('You cannot remove yourself from the workspace.', 400)

    const member = await prisma.user.findFirst({
      where: { id: params.id, workspaceId: actor.workspaceId },
      select: { id: true, name: true },
    })
    if (!member) return notFoundResponse('Member')

    try {
      const removed = await deleteUser(member.id)
      if (!removed) return errorResponse('Failed to remove member', 500)
    } catch (error) {
      if (error instanceof UserHasHistoryError) return errorResponse(error.message, 409)
      throw error
    }

    await createActivity({
      action: 'MEMBER_REMOVED',
      description: `Removed team member ${member.name}`,
      userId: actor.userId,
      workspaceId: actor.workspaceId,
    })

    return successResponse({ deleted: true })
  })(request)
}
