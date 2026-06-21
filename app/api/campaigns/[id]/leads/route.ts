import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getCampaignById, addLeadToCampaign, getLeadById } from '@/lib/db'
import { successResponse, errorResponse, notFoundResponse, forbiddenResponse } from '@/lib/api/response'
import { z } from 'zod'

const addLeadSchema = z.object({ leadId: z.string().min(1) })

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const campaign = await getCampaignById(params.id)
      if (!campaign) return notFoundResponse('Campaign')
      if (campaign.workspaceId !== ctx.workspaceId) return forbiddenResponse()

      const body: unknown = await request.json()
      const parsed = addLeadSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.errors[0]?.message ?? 'Invalid input')
      }

      const lead = await getLeadById(parsed.data.leadId)
      if (!lead) return notFoundResponse('Lead')
      if (lead.workspaceId !== ctx.workspaceId) return forbiddenResponse()
      if (lead.unsubscribed) return errorResponse('Lead is unsubscribed')

      const campaignLead = await addLeadToCampaign(params.id, parsed.data.leadId)
      if (!campaignLead) return errorResponse('Failed to add lead to campaign')

      return successResponse(campaignLead, 201)
    } catch {
      return errorResponse('Failed to add lead to campaign', 500)
    }
  })(request)
}
