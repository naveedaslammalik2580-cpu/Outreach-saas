import { notificationScope } from '@/lib/server/brandAccess'
import type { NextRequest, NextResponse } from 'next/server'
import { successResponse } from '@/lib/api/response'
import { withActor } from '@/lib/server/route'
import { unreadCount } from '@/lib/server/notifications'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withActor(async (_req, actor) => {
    const count = await unreadCount(actor.userId, actor.workspaceId, await notificationScope(actor, request.url))
    return successResponse({ count })
  })(request)
}
