import type { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db/client'
import { successResponse, notFoundResponse, forbiddenResponse } from '@/lib/api/response'
import { withActor } from '@/lib/server/route'
import { listAssignedSenders } from '@/lib/server/senderPolicy'
import { resolveBrandContext, scopedBrandIds } from '@/lib/server/brandAccess'

export const dynamic = 'force-dynamic'

/** Sender accounts assigned to one member. Members may only ask about themselves. */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const params = await context.params
  return withActor(async (_req, actor) => {
    if (params.id !== actor.userId && !actor.isAdmin) return forbiddenResponse()

    const member = await prisma.user.findFirst({
      where: { id: params.id, workspaceId: actor.workspaceId },
      select: { id: true, defaultSenderAccountId: true },
    })
    if (!member) return notFoundResponse('Member')

    const brandIds = scopedBrandIds(await resolveBrandContext(actor, request.url))
    const senders = (await listAssignedSenders(member.id, actor.workspaceId, undefined, actor.userId)).filter(sender => brandIds.includes(sender.brandId))
    return successResponse({
      items: senders,
      defaultSenderAccountId: senders.some(sender => sender.id === member.defaultSenderAccountId) ? member.defaultSenderAccountId : null,
    })
  })(request)
}
