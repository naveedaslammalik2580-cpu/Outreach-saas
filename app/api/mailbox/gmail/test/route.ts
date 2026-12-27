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
import {
  effectiveSenderDailyLimit,
  releaseDispatchCapacity,
  reserveDispatchCapacity,
  workspaceDay,
  type DispatchQuota,
} from '@/lib/server/quota'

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
    const [account, workspace] = await Promise.all([
      prisma.senderAccount.findUnique({
        where: { id: sender.id },
        select: { name: true, dailyLimit: true, warmupStatus: true },
      }),
      prisma.workspace.findUnique({
        where: { id: sender.workspaceId },
        select: { timezone: true },
      }),
    ])
    if (!account) return notFoundResponse('Sender account')

    // A test send is a real send from this mailbox, so it reserves against
    // the same daily quota as outreach — workspace-local day, warmup cap
    // included — before the provider is touched. Without this, repeated
    // test sends walked straight past the daily limit.
    const quota: DispatchQuota = {
      sender: {
        workspaceId: sender.workspaceId,
        senderAccountId: sender.id,
        day: workspaceDay(new Date(), workspace?.timezone ?? 'UTC'),
        limit: effectiveSenderDailyLimit(account),
      },
    }
    let reservation
    try {
      reservation = await reserveDispatchCapacity(quota)
    } catch (error) {
      // Fail closed: no reservation, no send.
      console.error('[api:gmail-test] quota reservation failed')
      return errorResponse('Could not reserve sending capacity for the test email', 503)
    }
    if (!reservation.ok) {
      return errorResponse(
        `Daily sending limit of ${reservation.limit} reached for this mailbox today. ` +
          'Wait for the daily reset before sending a test email.',
        429,
      )
    }

    let result
    try {
      result = await sendViaGmail({
        to: sender.email,
        from: formatFromHeader(account.name ?? '', sender.email),
        subject: 'Gmail mailbox test',
        html: '<p>Your Gmail mailbox is connected and sending works.</p>',
        text: 'Your Gmail mailbox is connected and sending works.',
        mailboxConnectionId: connection.id,
        expectedBinding: {
          workspaceId: sender.workspaceId,
          senderAccountId: sender.id,
          ownerId: sender.ownerId,
          brandId: sender.brandId,
          // A new sender starts inactive; proving its mailbox must work
          // before activation. Brand access is still re-verified.
          requireActiveSender: false,
        },
      })
    } catch (error) {
      // A throw mid-send is ambiguous — the message may have been accepted
      // — so the reservation stays taken, as for an ambiguous result.
      console.error('[api:gmail-test] send threw; keeping quota reservation')
      return errorResponse('Gmail test send failed', 502)
    }
    if (!result.success) {
      // Definite failure releases the reservation; an ambiguous outcome
      // keeps it — the message may have been accepted, and refunding it
      // would let the mailbox overshoot its daily limit.
      if (!result.ambiguous) {
        await releaseDispatchCapacity(quota).catch(() =>
          console.error('[api:gmail-test] quota release failed'),
        )
      }
      return errorResponse(result.error ?? 'Gmail test send failed', 502)
    }
    // A test send is still a send from this mailbox: count it in the daily
    // usage display. It intentionally creates no EmailLog — that table is
    // outreach history keyed to a lead, and a mailbox test has no lead.
    await prisma.senderAccount.update({
      where: { id: sender.id },
      data: { dailySent: { increment: 1 } },
    }).catch(() => console.error('[api:gmail-test] usage increment failed'))
    return successResponse({ ok: true, message: `Test email sent to ${sender.email}` })
  })(request)
}
