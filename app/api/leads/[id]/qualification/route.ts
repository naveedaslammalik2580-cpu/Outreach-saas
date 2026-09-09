import type { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db/client'
import { successResponse, notFoundResponse } from '@/lib/api/response'
import { withActor, readJson, str, serviceError } from '@/lib/server/route'
import { canAccessRecord } from '@/lib/server/authz'
import { setQualification } from '@/lib/server/replies'

/**
 * Sets reply qualification.
 *
 * Independent of the pipeline stage: qualifying a lead never moves it to
 * MEETING or CLOSED.
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withActor(async (req, actor) => {
    const lead = await prisma.lead.findFirst({
      where: { id: params.id, workspaceId: actor.workspaceId },
      select: { id: true, ownerId: true, workspaceId: true },
    })
    // 404 rather than 403 for another member's lead, so existence stays private.
    if (!lead || !canAccessRecord(actor, lead)) return notFoundResponse('Lead')

    const body = await readJson(req)
    const result = await setQualification({
      leadId: lead.id,
      workspaceId: actor.workspaceId,
      qualification: str(body, 'qualification') ?? '',
    })
    if (!result.ok) return serviceError(result)
    return successResponse(result.value)
  })(request)
}
