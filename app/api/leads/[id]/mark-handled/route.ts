import type { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db/client'
import { successResponse, notFoundResponse } from '@/lib/api/response'
import { withActor, serviceError } from '@/lib/server/route'
import { requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { markRepliesHandled } from '@/lib/server/replies'

/**
 * Records that a person has reviewed and dealt with the replies on a lead.
 *
 * Deliberately narrow. It sends nothing, changes no qualification, deletes no
 * history and never restarts a sequence — and a reply arriving afterwards
 * clears the flag again, so each new reply needs attention on its own.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const params = await context.params
  return withActor(async (_req, actor) => {
    const lead = await prisma.lead.findFirst({
      where: { id: params.id, workspaceId: actor.workspaceId },
      select: { id: true, ownerId: true, workspaceId: true, brandId: true },
    })
    // 404 rather than 403 for another member's lead, so existence stays private.
    if (!lead || !(await requireBrandRecordAccess(actor, lead, 'Lead')).ok) return notFoundResponse('Lead')

    const result = await markRepliesHandled({ leadId: lead.id, workspaceId: actor.workspaceId })
    if (!result.ok) return serviceError(result)
    return successResponse(result.value)
  })(request)
}
