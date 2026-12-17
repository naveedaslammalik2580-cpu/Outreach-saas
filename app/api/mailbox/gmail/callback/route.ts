import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { resolveActor } from '@/lib/server/authz'
import { appBaseUrl } from '@/lib/config/appUrl'
import { prisma } from '@/lib/db/client'
import {
  GMAIL_OAUTH_COOKIE,
  GMAIL_OAUTH_COOKIE_PATH,
  emailMatchesSender,
  exchangeCodeForTokens,
  fetchGoogleIdentity,
  gmailConfig,
  grantedScopeIncludesGmailSend,
  revokeGoogleGrant,
  storeGmailConnection,
  verifyOAuthCookie,
  verifyOAuthState,
} from '@/lib/email/mailbox/gmail'

export const dynamic = 'force-dynamic'

/** Every outcome clears the one-time OAuth cookie — success or refusal. */
function back(status: string): NextResponse {
  const response = NextResponse.redirect(
    `${appBaseUrl()}/resources?mailbox=${encodeURIComponent(status)}`,
  )
  response.cookies.set(GMAIL_OAUTH_COOKIE, '', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 0,
    path: GMAIL_OAUTH_COOKIE_PATH,
  })
  return response
}

/**
 * Google returns here. The signed state is not authority on its own: the
 * callback requires (1) an authenticated session belonging to the same user
 * who started the flow, (2) the one-time nonce cookie set on that browser at
 * connect time, and (3) the PKCE verifier from that cookie. The connected
 * Gmail must still be the sender address itself, and only the sender owner
 * can complete the flow.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (req, ctx: AuthContext) => {
    const params = new URL(req.url).searchParams
    if (params.get('error')) return back('cancelled')
    const code = params.get('code')
    const state = verifyOAuthState(params.get('state'))
    if (!code || !state) return back('invalid-state')
    // Session binding: whoever is logged in in this browser must be the user
    // who started the connect. A consent tricked out of the mailbox owner in
    // their own browser (logged in as themselves, or not at all) fails here.
    if (ctx.userId !== state.userId) return back('session-mismatch')
    const cookie = verifyOAuthCookie(state, req.cookies.get(GMAIL_OAUTH_COOKIE)?.value)
    if (!cookie) return back('invalid-state')
    const resolved = await resolveActor(ctx)
    if ('error' in resolved) return back('session-mismatch')
    const config = gmailConfig()
    if (!config) return back('not-configured')
    try {
      const sender = await prisma.senderAccount.findFirst({
        where: {
          id: state.senderAccountId,
          ownerId: state.userId,
          workspaceId: resolved.actor.workspaceId,
        },
        select: { id: true, email: true, ownerId: true, workspaceId: true },
      })
      if (!sender) return back('sender-not-found')
      const tokens = await exchangeCodeForTokens(config, code, cookie.codeVerifier)
      if (!tokens.refreshToken) return back('no-refresh-token')
      // A rejected connection must not leave a live grant behind at Google:
      // revoke the just-issued refresh token before refusing.
      const reject = async (status: string) => {
        const revoke = await revokeGoogleGrant(tokens.refreshToken!)
        if (!revoke.revoked) {
          console.warn(`[mailbox:gmail:callback] rejected (${status}) but grant revoke failed: ${revoke.error}`)
        }
        return back(status)
      }
      // The user can untick the send permission on Google's consent screen
      // and still complete the flow. Without gmail.send actually granted,
      // the connection would look healthy while every send fails.
      if (!grantedScopeIncludesGmailSend(tokens.scope)) return reject('scope-not-granted')
      let identity
      try {
        identity = await fetchGoogleIdentity(tokens.accessToken)
      } catch (error) {
        console.error('[mailbox:gmail:callback] userinfo failed', error)
        return reject('failed')
      }
      if (!identity.emailVerified) return reject('email-not-verified')
      if (!emailMatchesSender(identity.email, sender.email)) return reject('email-mismatch')
      const connectedEmail = identity.email
      await storeGmailConnection({
        sender,
        connectedEmail,
        refreshToken: tokens.refreshToken,
        scope: tokens.scope,
      })
      return back('connected')
    } catch (error) {
      console.error('[mailbox:gmail:callback]', error)
      return back('failed')
    }
  })(request)
}
