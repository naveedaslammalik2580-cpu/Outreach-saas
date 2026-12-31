import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getSenderAccountById } from '@/lib/db/senderAccounts'
import { successResponse, errorResponse, notFoundResponse } from '@/lib/api/response'
import { resolveActor } from '@/lib/server/authz'
import { requireBrandAccess, requireWorkspaceAdmin } from '@/lib/server/brandAccess'

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const params = await context.params
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const resolved = await resolveActor(ctx)
      if ('error' in resolved) return resolved.error
      const denied = requireWorkspaceAdmin(resolved.actor)
      if (denied) return denied

      const account = await getSenderAccountById(params.id)
      if (!account || account.workspaceId !== ctx.workspaceId) {
        return notFoundResponse('Sender account')
      }
      // Brand access as well as workspace. An admin holds every brand in their
      // own workspace, so this changes nothing for them today; it is here so
      // the rule is stated in one form everywhere, and so a sender outside the
      // caller's reach answers 404 rather than 403 — the same convention every
      // other record follows, and the one that does not confirm existence.
      const access = await requireBrandAccess(resolved.actor, account.brandId)
      if (!access.ok) return access.error

      const connected = account.mailboxConnection?.status === 'CONNECTED'
      return successResponse({
        ok: connected,
        message: connected ? 'Gmail connected.' : 'The sender must connect or reconnect Gmail before sending.',
      })
    } catch {
      return errorResponse('Failed to check Gmail connection', 500)
    }
  })(request)
}
