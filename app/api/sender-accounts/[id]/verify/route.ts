import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getSenderAccountById } from '@/lib/db/senderAccounts'
import { successResponse, errorResponse, notFoundResponse, forbiddenResponse } from '@/lib/api/response'

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const account = await getSenderAccountById(params.id)
      if (!account) return notFoundResponse('Sender account')
      if (account.workspaceId !== ctx.workspaceId) return forbiddenResponse()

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
