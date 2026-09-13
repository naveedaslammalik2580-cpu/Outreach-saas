import type { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db/client'
import { successResponse, notFoundResponse } from '@/lib/api/response'
import { withActor, serviceError } from '@/lib/server/route'
import { requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { approveCampaign } from '@/lib/server/campaignApproval'

/**
 * Approves a campaign's content for sending.
 *
 * A campaign being ACTIVE is not consent to send. Nothing dispatches until a
 * person approves it here, and editing the subject, body or sender afterwards
 * invalidates the approval so it must be reviewed again.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withActor(async (_req, actor) => {
    const campaign = await prisma.campaign.findFirst({
      where: { id: params.id, workspaceId: actor.workspaceId },
      select: { id: true, ownerId: true, workspaceId: true, brandId: true },
    })
    if (!campaign || !(await requireBrandRecordAccess(actor, campaign, 'Campaign')).ok) return notFoundResponse('Campaign')

    const result = await approveCampaign({
      campaignId: campaign.id,
      workspaceId: actor.workspaceId,
      approvedById: actor.userId,
    })
    if (!result.ok) return serviceError(result)
    return successResponse({ id: campaign.id, approved: true })
  })(request)
}
