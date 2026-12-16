import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { errorResponse, notFoundResponse, successResponse } from '@/lib/api/response'
import { resolveActor } from '@/lib/server/authz'
import { readJson, str } from '@/lib/server/route'
import { disconnectGmail, loadOwnedSender } from '@/lib/email/mailbox/gmail'

/** Disconnects the caller's own sender mailbox. Owner only. */
export async function POST(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (req, ctx: AuthContext) => {
    const resolved = await resolveActor(ctx)
    if ('error' in resolved) return resolved.error
    const body = await readJson(req)
    const senderAccountId = str(body, 'senderAccountId')
    if (!senderAccountId) return errorResponse('senderAccountId is required')
    const sender = await loadOwnedSender(
      senderAccountId,
      resolved.actor.userId,
      resolved.actor.workspaceId,
    )
    if (!sender) return notFoundResponse('Sender account')
    await disconnectGmail(sender.id)
    return successResponse({ disconnected: true })
  })(request)
}
