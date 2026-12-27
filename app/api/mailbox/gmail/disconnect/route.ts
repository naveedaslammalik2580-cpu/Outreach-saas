import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { errorResponse, notFoundResponse, successResponse } from '@/lib/api/response'
import { resolveActor } from '@/lib/server/authz'
import { readJson, str } from '@/lib/server/route'
import {
  StaleMailboxConnectionError,
  currentMailboxVersion,
  disconnectGmail,
  loadOwnedSender,
} from '@/lib/email/mailbox/gmail'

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
    // Fenced on the credential version authorized here: a replacement
    // stored after this check is never disconnected by this request.
    // Disconnect is deliberately NOT brand-gated — the owner must always
    // be able to revoke their own grant.
    let result
    try {
      result = await disconnectGmail({
        senderAccountId: sender.id,
        workspaceId: sender.workspaceId,
        ownerId: sender.ownerId,
        expectedVersion: await currentMailboxVersion(sender.id, sender.workspaceId),
      })
    } catch (error) {
      if (error instanceof StaleMailboxConnectionError) {
        return errorResponse('Mailbox changed. Refresh and try again.', 409)
      }
      throw error
    }
    // Honest about revocation: the local credential is cleared either way, but if
    // Google did not confirm the grant is revoked the user must be told it
    // may still be live and where to kill it manually.
    return successResponse({
      disconnected: result.disconnected,
      googleGrantRevoked: result.googleGrantRevoked,
      ...(result.revokeError
        ? {
            warning:
              'Disconnected locally, but Google did not confirm the permission was revoked. ' +
              'Remove this app at myaccount.google.com/permissions to be sure.',
          }
        : {}),
    })
  })(request)
}
