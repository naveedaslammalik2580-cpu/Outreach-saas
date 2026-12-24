import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { errorResponse, notFoundResponse, successResponse } from '@/lib/api/response'
import { resolveActor } from '@/lib/server/authz'
import { readJson, str } from '@/lib/server/route'
import { loadOwnedSender } from '@/lib/email/mailbox/gmail'
import { prisma } from '@/lib/db/client'
import { sendViaGmail } from '@/lib/email/providers/gmail'
import { formatFromHeader } from '@/lib/email/fromAddress'

/** Sends one test email from the connected Gmail to the owner's own address. */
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
    const connection = await prisma.mailboxConnection.findUnique({
      where: { senderAccountId_workspaceId: { senderAccountId: sender.id, workspaceId: sender.workspaceId } },
      select: { id: true, status: true, ownerId: true },
    })
    if (!connection || connection.ownerId !== sender.ownerId || connection.status !== 'CONNECTED') {
      return errorResponse('Gmail is not connected for this sender', 409)
    }
    const account = await prisma.senderAccount.findUnique({
      where: { id: sender.id },
      select: { name: true },
    })
    const result = await sendViaGmail({
      to: sender.email,
      from: formatFromHeader(account?.name ?? '', sender.email),
      subject: 'Gmail mailbox test',
      html: '<p>Your Gmail mailbox is connected and sending works.</p>',
      text: 'Your Gmail mailbox is connected and sending works.',
      mailboxConnectionId: connection.id,
    })
    if (!result.success) return errorResponse(result.error ?? 'Gmail test send failed', 502)
    // A test send is still a send from this mailbox: count it in the daily
    // usage display. It intentionally creates no EmailLog — that table is
    // outreach history keyed to a lead, and a mailbox test has no lead.
    await prisma.senderAccount.update({
      where: { id: sender.id },
      data: { dailySent: { increment: 1 } },
    }).catch((error) => console.error('[api:gmail-test] usage increment failed', error))
    return successResponse({ ok: true, message: `Test email sent to ${sender.email}` })
  })(request)
}
