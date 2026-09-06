import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getLeadById, getSenderAccountById, getUserById } from '@/lib/db'
import { Role } from '@/lib/db/types'
import { sendEmail } from '@/lib/email/sender'
import {
  successResponse,
  errorResponse,
  notFoundResponse,
  forbiddenResponse,
} from '@/lib/api/response'
import {
  EMAIL_DELIVERY_DISABLED_MESSAGE,
  isEmailDeliveryEnabled,
} from '@/lib/safety/controls'

const bodySchema = z.object({
  senderAccountId: z.string().uuid(),
  subject: z.string().min(1, 'Subject is required').max(500),
  body: z.string().min(1, 'Body is required'),
})

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  if (!isEmailDeliveryEnabled()) {
    return errorResponse(EMAIL_DELIVERY_DISABLED_MESSAGE, 503)
  }

  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const lead = await getLeadById(params.id)
      if (!lead) return notFoundResponse('Lead')
      if (lead.workspaceId !== ctx.workspaceId) return forbiddenResponse()

      // USER may only send to their own leads; ADMIN may send to any workspace lead
      const user = await getUserById(ctx.userId)
      if (!user) return errorResponse('User not found', 404)
      if (user.role === Role.USER && lead.ownerId !== ctx.userId) return forbiddenResponse()

      const rawBody: unknown = await request.json()
      const parsed = bodySchema.safeParse(rawBody)
      if (!parsed.success) {
        return errorResponse(parsed.error.errors[0]?.message ?? 'Invalid input')
      }

      const { senderAccountId, subject, body } = parsed.data

      const senderAccount = await getSenderAccountById(senderAccountId)
      if (!senderAccount) return notFoundResponse('Sender account')
      if (senderAccount.workspaceId !== ctx.workspaceId) return forbiddenResponse()

      const result = await sendEmail({
        to: lead.email,
        senderAccountId,
        subject,
        body,
        leadId: lead.id,
        sentById: ctx.userId,
      })

      if (!result.success) {
        // 422 so the client can display the reason without treating it as a network error
        return errorResponse(result.error ?? 'Send failed', 422)
      }

      return successResponse({
        emailLogId: result.emailLogId,
        messageId: result.messageId,
        provider: result.provider,
      })
    } catch {
      return errorResponse('Failed to send email', 500)
    }
  })(request)
}
