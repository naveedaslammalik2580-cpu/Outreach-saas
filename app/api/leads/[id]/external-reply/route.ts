import type { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db/client'
import { successResponse, notFoundResponse } from '@/lib/api/response'
import { withActor, readJson, str, serviceError } from '@/lib/server/route'
import { requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { recordExternalReply } from '@/lib/server/replies'

/**
 * Records a reply that arrived outside the product.
 *
 * Stored as MANUAL with the acting user, so it is never mistaken for — or
 * counted as — a provider-confirmed reply. It does stop cold outreach.
 */
export async function POST(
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
    const receivedRaw = str(body, 'receivedAt')
    const receivedAt = receivedRaw ? new Date(receivedRaw) : undefined

    const result = await recordExternalReply({
      workspaceId: actor.workspaceId,
      leadId: lead.id,
      actorId: actor.userId,
      actorName: actor.name,
      bodyText: str(body, 'bodyText') ?? '',
      subject: str(body, 'subject') ?? null,
      receivedAt: receivedAt && !Number.isNaN(receivedAt.getTime()) ? receivedAt : undefined,
    })
    if (!result.ok) return serviceError(result)
    return successResponse(result.value, 201)
  })(request)
}
