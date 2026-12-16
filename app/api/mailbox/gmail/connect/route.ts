import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { errorResponse, notFoundResponse } from '@/lib/api/response'
import { resolveActor } from '@/lib/server/authz'
import {
  GMAIL_NOT_CONFIGURED,
  createOAuthState,
  gmailAuthUrl,
  gmailConfig,
  loadOwnedSender,
} from '@/lib/email/mailbox/gmail'

/** Starts Gmail connect for one sender account. Owner only — see loadOwnedSender. */
export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    const resolved = await resolveActor(ctx)
    if ('error' in resolved) return resolved.error
    const senderAccountId = new URL(request.url).searchParams.get('senderAccountId')
    if (!senderAccountId) return errorResponse('senderAccountId is required')
    const sender = await loadOwnedSender(
      senderAccountId,
      resolved.actor.userId,
      resolved.actor.workspaceId,
    )
    if (!sender) return notFoundResponse('Sender account')
    const config = gmailConfig()
    if (!config) return errorResponse(GMAIL_NOT_CONFIGURED, 503)
    const state = createOAuthState(resolved.actor.userId, sender.id)
    return NextResponse.redirect(gmailAuthUrl(config, state))
  })(request)
}
