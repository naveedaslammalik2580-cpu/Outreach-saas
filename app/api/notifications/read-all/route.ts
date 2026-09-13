import { notificationScope } from '@/lib/server/brandAccess'
import type { NextRequest, NextResponse } from 'next/server'
import { successResponse } from '@/lib/api/response'
import { withActor } from '@/lib/server/route'
import { markAllRead } from '@/lib/server/notifications'

export async function POST(request: NextRequest): Promise<NextResponse> {
  return withActor(async (_req, actor) => {
    const updated = await markAllRead(actor.userId, actor.workspaceId, await notificationScope(actor, request.url))
    return successResponse({ updated })
  })(request)
}
