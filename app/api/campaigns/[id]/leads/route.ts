import { resolveActor } from '@/lib/server/authz'
import { requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getCampaignById, addLeadToCampaign, getLeadById } from '@/lib/db'
import { successResponse, errorResponse, notFoundResponse } from '@/lib/api/response'
import { z } from 'zod'

const addLeadSchema = z.object({ leadId: z.string().min(1) })

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const campaign = await getCampaignById(params.id)
      if (!campaign) return notFoundResponse('Campaign')
      if (!(await requireBrandRecordAccess(resolved.actor, campaign, 'Campaign')).ok) return notFoundResponse('Campaign')

      const body: unknown = await request.json()
      const parsed = addLeadSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.errors[0]?.message ?? 'Invalid input')
      }

      const lead = await getLeadById(parsed.data.leadId)
      if (!lead) return notFoundResponse('Lead')
      if (!(await requireBrandRecordAccess(resolved.actor, lead, 'Lead')).ok) return notFoundResponse('Lead')
      if (lead.unsubscribed) return errorResponse('Lead is unsubscribed')

      const campaignLead = await addLeadToCampaign(params.id, parsed.data.leadId)
      if (!campaignLead) return errorResponse('Failed to add lead to campaign')

      return successResponse(campaignLead, 201)
    } catch {
      return errorResponse('Failed to add lead to campaign', 500)
    }
  })(request)
}
