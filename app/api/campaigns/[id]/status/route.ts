import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getCampaignById, updateCampaignStatus } from '@/lib/db'
import { successResponse, errorResponse, notFoundResponse, forbiddenResponse } from '@/lib/api/response'
import { campaignStatusSchema } from '@/lib/api/validation'

export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const campaign = await getCampaignById(params.id)
      if (!campaign) return notFoundResponse('Campaign')
      if (campaign.workspaceId !== ctx.workspaceId) return forbiddenResponse()

      const body: unknown = await request.json()
      const parsed = campaignStatusSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.errors[0]?.message ?? 'Invalid input')
      }

      const updated = await updateCampaignStatus(params.id, parsed.data.status)
      return successResponse(updated)
    } catch {
      return errorResponse('Failed to update campaign status', 500)
    }
  })(request)
}
