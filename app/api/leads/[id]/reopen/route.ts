import type { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db/client'
import { successResponse, notFoundResponse } from '@/lib/api/response'
import { withActor, serviceError } from '@/lib/server/route'
import { requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { reopenReplies } from '@/lib/server/replies'

/** Puts a lead back in the needs-attention queue. Sends nothing. */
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

    const result = await reopenReplies({ leadId: lead.id, workspaceId: actor.workspaceId })
    if (!result.ok) return serviceError(result)
    return successResponse(result.value)
  })(request)
}
