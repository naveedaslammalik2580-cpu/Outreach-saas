import { resolveBrandContext, scopedBrandIds } from '@/lib/server/brandAccess'
import type { NextRequest, NextResponse } from 'next/server'
import { successResponse } from '@/lib/api/response'
import { withActor } from '@/lib/server/route'
import { myPerformance } from '@/lib/server/performance'
import type { MyPerformance } from '@/lib/workflow/types'

export const dynamic = 'force-dynamic'

const EMPTY: MyPerformance = {
  emailsSent: 0, opened: 0, openRate: 0, clicked: 0, clickRate: 0, replied: 0, replyRate: 0,
  followUpsSent: 0, bounced: 0, bounceRate: 0,
}

/**
 * The caller's own performance, for the dashboard's "My Performance" section.
 *
 * Always the signed-in user — there is no user parameter to tamper with — over
 * the brands the caller may see, narrowed to the selected brand.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  return withActor(async (req, actor) => {
    const brandIds = scopedBrandIds(await resolveBrandContext(actor, req.url))
    if (!brandIds.length) return successResponse(EMPTY)
    const figures = await myPerformance(
      actor.workspaceId,
      { id: actor.userId, name: actor.name, email: actor.email, role: actor.role },
      { brandIds },
    )
    return successResponse(figures)
  })(request)
}
