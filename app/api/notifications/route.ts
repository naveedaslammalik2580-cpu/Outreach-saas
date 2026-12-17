import { notificationScope } from '@/lib/server/brandAccess'
import type { NextRequest, NextResponse } from 'next/server'
import { successResponse } from '@/lib/api/response'
import { withActor } from '@/lib/server/route'
import { listNotifications } from '@/lib/server/notifications'

export const dynamic = 'force-dynamic'

/**
 * The caller's own notifications.
 *
 * Scoped by userId in the query itself, so there is no filter a caller could
 * supply to read somebody else's list.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  return withActor(async (req, actor) => {
    const params = new URL(req.url).searchParams
    const result = await listNotifications({
      scope: await notificationScope(actor, req.url),
      userId: actor.userId,
      workspaceId: actor.workspaceId,
      unreadOnly: params.get('unread') === 'true',
      type: params.get('type') ?? undefined,
      severity: params.get('severity') ?? undefined,
      page: Number.parseInt(params.get('page') ?? '1', 10) || 1,
      limit: Number.parseInt(params.get('limit') ?? '20', 10) || 20,
    })
    return successResponse(result)
  })(request)
}
