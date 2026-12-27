import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { resolveActor } from '@/lib/server/authz'
import { appBaseUrl } from '@/lib/config/appUrl'
import { prisma } from '@/lib/db/client'
import { principalBrandAccessWithin } from '@/lib/server/brandAccess'
import { captureServerError } from '@/lib/observability/capture'
import {
  GMAIL_OAUTH_COOKIE,
  GMAIL_OAUTH_COOKIE_PATH,
  StaleMailboxConnectionError,
  decryptStoredToken,
  emailMatchesSender,
  exchangeCodeForTokens,
  fetchGoogleIdentity,
  gmailConfig,
  grantedScopeIncludesGmailSend,
  loadOwnedSender,
  revokeGoogleGrant,
  revokeGrantIfNotStored,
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
 * connect time, and (3) the PKCE verifier from that cookie. The state also
 * carries the exact binding consent started from (workspace, brand, sender
 * email, prior credential version); after the network calls the sender is
 * re-loaded and every part of that binding is re-verified, so stale consent
 * cannot overwrite a newer connection, resurrect a disconnect, or land on a
 * sender whose ownership or brand access changed mid-flow. Any grant that
 * will not be stored is revoked — unless that exact token is already the
 * stored connected credential.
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
    const binding = state.binding
    if (!binding) return back('invalid-state')
    const resolved = await resolveActor(ctx)
    if ('error' in resolved) return back('session-mismatch')
    if (resolved.actor.workspaceId !== binding.workspaceId) return back('session-mismatch')
    const config = gmailConfig()
    if (!config) return back('not-configured')

    // Pre-exchange check: refuse before touching Google when the sender is
    // already gone or no longer the owner's. The authoritative recheck is
    // after the network calls, below.
    const before = await loadOwnedSender(state.senderAccountId, state.userId, binding.workspaceId)
    if (!before || before.brandId !== binding.brandId || !emailMatchesSender(before.email, binding.senderEmail)) {
      return back('sender-not-found')
    }

    let tokens
    try {
      tokens = await exchangeCodeForTokens(config, code, cookie.codeVerifier)
    } catch (error) {
      captureServerError(error, { area: 'mailbox:gmail:callback:exchange' })
      return back('failed')
    }

    const scope = {
      senderAccountId: state.senderAccountId,
      workspaceId: binding.workspaceId,
      ownerId: state.userId,
    }
    // A rejected connection must not leave a live grant behind at Google.
    const reject = async (status: string) => {
      if (tokens.refreshToken) {
        const revoke = await revokeGrantIfNotStored({ ...scope, refreshToken: tokens.refreshToken })
        if (!revoke.revoked) {
          console.warn(`[mailbox:gmail:callback] rejected (${status}) but grant revoke failed`)
        }
      } else {
        // No refresh token was issued; revoke the access token's grant only
        // when no connected credential is stored that it might belong to.
        const existing = await prisma.mailboxConnection.findFirst({
          where: { ...scope, status: 'CONNECTED' },
          select: { id: true },
        }).catch(() => null)
        if (!existing) await revokeGoogleGrant(tokens.accessToken).catch(() => undefined)
      }
      return back(status)
    }

    try {
      if (!tokens.refreshToken) return reject('no-refresh-token')
      // The user can untick the send permission on Google's consent screen
      // and still complete the flow. Without gmail.send actually granted,
      // the connection would look healthy while every send fails.
      if (!grantedScopeIncludesGmailSend(tokens.scope)) return reject('scope-not-granted')
      let identity
      try {
        identity = await fetchGoogleIdentity(tokens.accessToken)
      } catch (error) {
        captureServerError(error, { area: 'mailbox:gmail:callback:userinfo' })
        return reject('failed')
      }
      if (!identity.emailVerified) return reject('email-not-verified')

      // Authoritative recheck AFTER the network calls: ownership, workspace,
      // brand, sender email and brand membership must all still match the
      // binding consent started from.
      const sender = await loadOwnedSender(state.senderAccountId, state.userId, binding.workspaceId)
      if (
        !sender ||
        sender.brandId !== binding.brandId ||
        !emailMatchesSender(sender.email, binding.senderEmail)
      ) {
        return reject('sender-not-found')
      }
      const brandOk = await principalBrandAccessWithin(
        prisma as never,
        state.userId,
        binding.workspaceId,
        binding.brandId,
      )
      if (!brandOk) return reject('sender-not-found')
      if (!emailMatchesSender(identity.email, sender.email)) return reject('email-mismatch')

      const stored = await storeGmailConnection({
        sender,
        connectedEmail: identity.email,
        refreshToken: tokens.refreshToken,
        scope: tokens.scope,
        expectedVersion: binding.expectedVersion,
      })
      // The replaced grant must not stay live at Google. Skip when Google
      // reissued the identical token that is now stored.
      if (stored.previousEncryptedRefreshToken) {
        const previous = decryptStoredToken(stored.previousEncryptedRefreshToken)
        if (previous && previous !== tokens.refreshToken) {
          const revoke = await revokeGoogleGrant(previous)
          if (!revoke.revoked) {
            console.warn('[mailbox:gmail:callback] replaced grant revoke failed')
          }
        }
      }
      return back('connected')
    } catch (error) {
      if (error instanceof StaleMailboxConnectionError) return reject('stale-consent')
      captureServerError(error, { area: 'mailbox:gmail:callback:store' })
      // The grant was issued but could not be stored; do not leave it live.
      return reject('failed')
    }
  })(request)
}
