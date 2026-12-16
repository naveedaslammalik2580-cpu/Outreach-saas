import { resolveActor } from '@/lib/server/authz'
import { requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getCampaignById, createActivity } from '@/lib/db'
import { dispatchCampaign } from '@/lib/email/dispatcher'
import { successResponse, errorResponse, notFoundResponse } from '@/lib/api/response'
import { consumeRateLimit } from '@/lib/security/rate-limiter'
import {
  EMAIL_DELIVERY_DISABLED_MESSAGE,
  isEmailDeliveryEnabled,
} from '@/lib/safety/controls'

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  if (!isEmailDeliveryEnabled()) {
    return errorResponse(EMAIL_DELIVERY_DISABLED_MESSAGE, 503)
  }

  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const rl = await consumeRateLimit('email-send', ctx.userId)
      if (!rl.allowed) {
        const retryAfter = Math.ceil(rl.msBeforeNext / 1000)
        const res = NextResponse.json({ error: 'Too many requests' }, { status: 429 })
        res.headers.set('Retry-After', String(retryAfter))
        return res
      }

      const campaign = await getCampaignById(params.id)
      if (!campaign) return notFoundResponse('Campaign')
      if (!(await requireBrandRecordAccess(resolved.actor, campaign, 'Campaign')).ok) return notFoundResponse('Campaign')

      if (campaign.status !== 'ACTIVE') {
        return errorResponse('Campaign must be ACTIVE to send', 400)
      }

      if (!campaign.senderAccountId) {
        return errorResponse('No sender account assigned to campaign', 400)
      }

      const result = await dispatchCampaign(params.id, ctx.userId)

      await createActivity({
        action: 'campaign_sent',
        description: `Campaign dispatched: ${result.sent} sent, ${result.failed} failed, ${result.skipped} skipped`,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      })

      return successResponse(result)
    } catch (err) {
      if (err instanceof Error) {
        return errorResponse(err.message, 400)
      }
      return errorResponse('Failed to dispatch campaign', 500)
    }
  })(request)
}
