import { resolveActor } from '@/lib/server/authz'
import { requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getCampaignById, removeLeadFromCampaign } from '@/lib/db'
import { successResponse, errorResponse, notFoundResponse } from '@/lib/api/response'

export async function DELETE(
  request: NextRequest,
  { params }: { params: { id: string; leadId: string } },
): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const campaign = await getCampaignById(params.id)
      if (!campaign) return notFoundResponse('Campaign')
      if (!(await requireBrandRecordAccess(resolved.actor, campaign, 'Campaign')).ok) return notFoundResponse('Campaign')

      await removeLeadFromCampaign(params.id, params.leadId)
      return successResponse({ deleted: true })
    } catch {
      return errorResponse('Failed to remove lead from campaign', 500)
    }
  })(request)
}
