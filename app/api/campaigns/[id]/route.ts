import { resolveActor } from '@/lib/server/authz'
import { requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getCampaignById } from '@/lib/db'
import { successResponse, errorResponse, notFoundResponse } from '@/lib/api/response'

export const dynamic = 'force-dynamic'

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const campaign = await getCampaignById(params.id)
      if (!campaign) return notFoundResponse('Campaign')
      const access = await requireBrandRecordAccess(resolved.actor, campaign, 'Campaign')
      if (!access.ok) return access.error
      return successResponse(campaign)
    } catch {
      return errorResponse('Failed to fetch campaign', 500)
    }
  })(request)
}

/**
 * Legacy Campaigns is retired (2026-12-20): editing or deleting a campaign
 * answers 410 Gone. GET above stays read-only; rows are kept, never deleted
 * through the API. Use Batches instead.
 */
export async function PATCH(): Promise<NextResponse> {
  return errorResponse('Campaigns are retired. Use Batches instead.', 410)
}

export async function DELETE(): Promise<NextResponse> {
  return errorResponse('Campaigns are retired. Use Batches instead.', 410)
}
