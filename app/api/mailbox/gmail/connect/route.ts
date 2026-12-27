import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { errorResponse, notFoundResponse } from '@/lib/api/response'
import { resolveActor } from '@/lib/server/authz'
import {
  GMAIL_NOT_CONFIGURED,
  GMAIL_OAUTH_COOKIE,
  GMAIL_OAUTH_COOKIE_PATH,
  GMAIL_OAUTH_TTL_SECONDS,
  createOAuthFlow,
  currentMailboxVersion,
  gmailAuthUrl,
  gmailConfig,
  loadOwnedSender,
} from '@/lib/email/mailbox/gmail'
import { principalBrandAccessWithin } from '@/lib/server/brandAccess'
import { prisma } from '@/lib/db/client'

export const dynamic = 'force-dynamic'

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
    // Brand membership is re-derived from the database: a member removed
    // from the brand cannot (re)connect a mailbox for that brand's sender.
    const brandOk = await principalBrandAccessWithin(
      prisma as never,
      resolved.actor.userId,
      resolved.actor.workspaceId,
      sender.brandId,
    )
    if (!brandOk) return notFoundResponse('Sender account')
    const config = gmailConfig()
    if (!config) return errorResponse(GMAIL_NOT_CONFIGURED, 503)
    const flow = createOAuthFlow(resolved.actor.userId, sender.id, {
      workspaceId: sender.workspaceId,
      brandId: sender.brandId,
      senderEmail: sender.email,
      expectedVersion: await currentMailboxVersion(sender.id, sender.workspaceId),
    })
    const response = NextResponse.redirect(gmailAuthUrl(config, flow.state, flow.codeChallenge))
    // Bind the flow to THIS browser: the one-time nonce + PKCE verifier live
    // only in this httpOnly cookie. The callback verifies and clears it.
    // SameSite=Lax (not Strict) so the cookie survives Google's top-level
    // redirect back to the callback.
    response.cookies.set(GMAIL_OAUTH_COOKIE, flow.cookieValue, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: GMAIL_OAUTH_TTL_SECONDS,
      path: GMAIL_OAUTH_COOKIE_PATH,
    })
    return response
  })(request)
}
