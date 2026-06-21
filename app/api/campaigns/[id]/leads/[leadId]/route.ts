import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getCampaignById, removeLeadFromCampaign } from '@/lib/db'
import { successResponse, errorResponse, notFoundResponse, forbiddenResponse } from '@/lib/api/response'

export async function DELETE(
  request: NextRequest,
  { params }: { params: { id: string; leadId: string } },
): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const campaign = await getCampaignById(params.id)
      if (!campaign) return notFoundResponse('Campaign')
      if (campaign.workspaceId !== ctx.workspaceId) return forbiddenResponse()

      await removeLeadFromCampaign(params.id, params.leadId)
      return successResponse({ deleted: true })
    } catch {
      return errorResponse('Failed to remove lead from campaign', 500)
    }
  })(request)
}
