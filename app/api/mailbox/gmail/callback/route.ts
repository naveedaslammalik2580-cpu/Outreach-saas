import { NextRequest, NextResponse } from 'next/server'
import { appBaseUrl } from '@/lib/config/appUrl'
import { prisma } from '@/lib/db/client'
import {
  emailMatchesSender,
  exchangeCodeForTokens,
  fetchGoogleEmail,
  gmailConfig,
  storeGmailConnection,
  verifyOAuthState,
} from '@/lib/email/mailbox/gmail'

function back(status: string): NextResponse {
  return NextResponse.redirect(`${appBaseUrl()}/resources?mailbox=${encodeURIComponent(status)}`)
}

/**
 * Google returns here. Authority is the signed state minted by the
 * authenticated connect route, bound to user + sender; the connected Gmail
 * must be the sender address itself.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const params = new URL(request.url).searchParams
  if (params.get('error')) return back('cancelled')
  const code = params.get('code')
  const state = verifyOAuthState(params.get('state'))
  if (!code || !state) return back('invalid-state')
  const config = gmailConfig()
  if (!config) return back('not-configured')
  try {
    const sender = await prisma.senderAccount.findFirst({
      where: { id: state.senderAccountId, ownerId: state.userId },
      select: { id: true, email: true, ownerId: true, workspaceId: true },
    })
    if (!sender) return back('sender-not-found')
    const tokens = await exchangeCodeForTokens(config, code)
    if (!tokens.refreshToken) return back('no-refresh-token')
    const connectedEmail = await fetchGoogleEmail(tokens.accessToken)
    if (!emailMatchesSender(connectedEmail, sender.email)) return back('email-mismatch')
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
}
