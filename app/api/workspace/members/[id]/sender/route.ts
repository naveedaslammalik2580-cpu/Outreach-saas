import type { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db/client'
import {
  successResponse,
  errorResponse,
  notFoundResponse,
  forbiddenResponse,
} from '@/lib/api/response'
import { withActor, readJson, str } from '@/lib/server/route'

/**
 * Assigns a member's default sender.
 *
 * Admin-only, and scoped to the admin's own workspace. The sender must already
 * be assigned to that member — this sets which of *their* senders is the
 * default, it does not grant access to somebody else's.
 *
 * Changing the default deliberately does not touch historical attribution on
 * messages already sent.
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withActor(async (req, actor) => {
    if (!actor.isAdmin) return forbiddenResponse()

    const member = await prisma.user.findFirst({
      where: { id: params.id, workspaceId: actor.workspaceId },
      select: { id: true, name: true },
    })
    if (!member) return notFoundResponse('Member')

    const body = await readJson(req)
    const senderAccountId = str(body, 'senderAccountId')

    if (senderAccountId) {
      const sender = await prisma.senderAccount.findFirst({
        where: { id: senderAccountId, workspaceId: actor.workspaceId },
        select: { id: true, ownerId: true, isActive: true },
      })
      if (!sender) return notFoundResponse('Sender account')
      if (sender.ownerId !== member.id) {
        return errorResponse('That sender account is not assigned to this member.', 422)
      }
      if (!sender.isActive) {
        return errorResponse('That sender account is inactive.', 422)
      }
    }

    const updated = await prisma.user.update({
      where: { id: member.id },
      data: { defaultSenderAccountId: senderAccountId ?? null },
      select: { id: true, name: true, defaultSenderAccountId: true },
    })
    return successResponse(updated)
  })(request)
}
