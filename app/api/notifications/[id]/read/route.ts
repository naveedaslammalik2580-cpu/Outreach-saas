import { notificationScope } from '@/lib/server/brandAccess'
import type { NextRequest, NextResponse } from 'next/server'
import { successResponse, notFoundResponse } from '@/lib/api/response'
import { withActor } from '@/lib/server/route'
import { markRead } from '@/lib/server/notifications'

/**
 * Marks one notification read.
 *
 * The update is filtered by the caller's own userId, so guessing another
 * user's notification id changes nothing and reports 404.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withActor(async (_req, actor) => {
    const changed = await markRead(params.id, actor.userId, await notificationScope(actor, request.url))
    if (!changed) return notFoundResponse('Notification')
    return successResponse({ id: params.id, read: true })
  })(request)
}
