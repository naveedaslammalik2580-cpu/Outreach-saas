import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getSenderAccountById } from '@/lib/db/senderAccounts'
import { successResponse, errorResponse, notFoundResponse } from '@/lib/api/response'
import { resolveActor } from '@/lib/server/authz'
import { requireBrandAccess, requireWorkspaceAdmin } from '@/lib/server/brandAccess'

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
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

      const brevoConfigured = Boolean(process.env.BREVO_API_KEY)
      const resendConfigured = Boolean(process.env.RESEND_API_KEY)

      if (!brevoConfigured && !resendConfigured) {
        return successResponse({
          ok: false,
          message: 'No email API keys configured. Set BREVO_API_KEY and/or RESEND_API_KEY.',
        })
      }

      const providers: string[] = []
      if (brevoConfigured) providers.push('Brevo')
      if (resendConfigured) providers.push('Resend')

      return successResponse({
        ok: true,
        message: `${providers.join(' + ')} configured. ${!brevoConfigured ? 'Brevo missing — only Resend available.' : !resendConfigured ? 'Resend missing — no fallback.' : 'Failover enabled.'}`,
      })
    } catch {
      return errorResponse('Failed to check API configuration', 500)
    }
  })(request)
}
