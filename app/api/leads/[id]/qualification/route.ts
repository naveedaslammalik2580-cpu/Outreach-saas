import type { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db/client'
import { successResponse, notFoundResponse } from '@/lib/api/response'
import { withActor, readJson, str, serviceError } from '@/lib/server/route'
import { requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { setQualification } from '@/lib/server/replies'

/**
 * Sets reply qualification.
 *
 * Independent of the pipeline stage: qualifying a lead never moves it to
 * MEETING or CLOSED.
 */
export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const params = await context.params
  return withActor(async (req, actor) => {
    const lead = await prisma.lead.findFirst({
      where: { id: params.id, workspaceId: actor.workspaceId },
      select: { id: true, ownerId: true, workspaceId: true, brandId: true },
    })
    // 404 rather than 403 for another member's lead, so existence stays private.
    if (!lead || !(await requireBrandRecordAccess(actor, lead, 'Lead')).ok) return notFoundResponse('Lead')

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
