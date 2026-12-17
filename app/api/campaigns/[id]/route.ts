import { resolveActor } from '@/lib/server/authz'
import { requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getCampaignById, updateCampaign, deleteCampaign } from '@/lib/db'
import { successResponse, errorResponse, notFoundResponse } from '@/lib/api/response'
import { updateCampaignSchema } from '@/lib/api/validation'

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

export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const existing = await getCampaignById(params.id)
      if (!existing) return notFoundResponse('Campaign')
      const access = await requireBrandRecordAccess(resolved.actor, existing, 'Campaign')
      if (!access.ok) return access.error

      const body: unknown = await request.json()
      const parsed = updateCampaignSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.errors[0]?.message ?? 'Invalid input')
      }

      const campaign = await updateCampaign(params.id, parsed.data)
      return successResponse(campaign)
    } catch {
      return errorResponse('Failed to update campaign', 500)
    }
  })(request)
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const existing = await getCampaignById(params.id)
      if (!existing) return notFoundResponse('Campaign')
      const access = await requireBrandRecordAccess(resolved.actor, existing, 'Campaign')
      if (!access.ok) return access.error

      await deleteCampaign(params.id)
      return successResponse({ deleted: true })
    } catch {
      return errorResponse('Failed to delete campaign', 500)
    }
  })(request)
}
