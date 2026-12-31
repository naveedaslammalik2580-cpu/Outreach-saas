import type { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db/client'
import {
  successResponse,
  notFoundResponse,
  forbiddenResponse,
} from '@/lib/api/response'
import { withActor, readJson, str } from '@/lib/server/route'
import { principalBrandAccessWithin } from '@/lib/server/brandAccess'

/**
 * Sets a member's default sender — a preference, not a grant.
 *
 * Admins can select a member's connected mailbox on an accessible brand.
 * Setting a default never transfers mailbox access.
 *
 * Changing the default deliberately does not touch historical attribution on
 * messages already sent.
 */
export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const params = await context.params
  return withActor(async (req, actor) => {
    if (!actor.isAdmin) return forbiddenResponse()

    const member = await prisma.user.findFirst({
      where: { id: params.id, workspaceId: actor.workspaceId },
      select: { id: true, name: true },
    })
    if (!member) return notFoundResponse('Member')

    const body = await readJson(req)
    const senderAccountId = str(body, 'senderAccountId') || null

    return prisma.$transaction(async tx => {
      const admin = await tx.user.findFirst({ where: { id: actor.userId, workspaceId: actor.workspaceId, role: 'ADMIN' } })
      if (!admin) return forbiddenResponse()
      if (senderAccountId) {
        const sender = await tx.senderAccount.findFirst({
          where: { id: senderAccountId, workspaceId: actor.workspaceId, ownerId: member.id },
          select: { id: true, brandId: true, mailboxConnection: { select: { ownerId: true, status: true } } },
        })
        if (sender?.mailboxConnection?.ownerId !== member.id || sender.mailboxConnection.status !== 'CONNECTED') {
          return notFoundResponse('Sender account')
        }
        if (!await principalBrandAccessWithin(tx, member.id, actor.workspaceId, sender.brandId, false)) {
          return notFoundResponse('Sender account')
        }
      }

      const updated = await tx.user.update({
        where: { id: member.id },
        data: { defaultSenderAccountId: senderAccountId },
        select: { id: true, name: true, defaultSenderAccountId: true },
      })
      return successResponse(updated)
    })
  })(request)
}
