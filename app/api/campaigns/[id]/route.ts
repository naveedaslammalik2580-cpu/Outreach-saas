import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getCampaignById, updateCampaign, deleteCampaign } from '@/lib/db'
import { successResponse, errorResponse, notFoundResponse, forbiddenResponse } from '@/lib/api/response'
import { updateCampaignSchema } from '@/lib/api/validation'

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const campaign = await getCampaignById(params.id)
      if (!campaign) return notFoundResponse('Campaign')
      if (campaign.workspaceId !== ctx.workspaceId) return forbiddenResponse()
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
      const existing = await getCampaignById(params.id)
      if (!existing) return notFoundResponse('Campaign')
      if (existing.workspaceId !== ctx.workspaceId) return forbiddenResponse()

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
      const existing = await getCampaignById(params.id)
      if (!existing) return notFoundResponse('Campaign')
      if (existing.workspaceId !== ctx.workspaceId) return forbiddenResponse()

      await deleteCampaign(params.id)
      return successResponse({ deleted: true })
    } catch {
      return errorResponse('Failed to delete campaign', 500)
    }
  })(request)
}
