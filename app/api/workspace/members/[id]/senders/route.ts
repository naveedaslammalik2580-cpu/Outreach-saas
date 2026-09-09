import type { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db/client'
import { successResponse, notFoundResponse, forbiddenResponse } from '@/lib/api/response'
import { withActor } from '@/lib/server/route'
import { listAssignedSenders } from '@/lib/server/senderPolicy'

/** Sender accounts assigned to one member. Members may only ask about themselves. */
export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withActor(async (_req, actor) => {
    if (params.id !== actor.userId && !actor.isAdmin) return forbiddenResponse()

    const member = await prisma.user.findFirst({
      where: { id: params.id, workspaceId: actor.workspaceId },
      select: { id: true, defaultSenderAccountId: true },
    })
    if (!member) return notFoundResponse('Member')

    const senders = await listAssignedSenders(member.id, actor.workspaceId)
    return successResponse({
      items: senders,
      defaultSenderAccountId: member.defaultSenderAccountId,
    })
  })(request)
}
