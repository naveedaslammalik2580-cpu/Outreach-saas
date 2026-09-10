import crypto from 'crypto'
import type { NextRequest, NextResponse } from 'next/server'
import { EmailSource } from '@prisma/client'
import { prisma } from '@/lib/db/client'
import { successResponse, errorResponse, notFoundResponse } from '@/lib/api/response'
import { withActor, readJson, str, bool } from '@/lib/server/route'
import { canAccessBrandRecord, listAccessibleBrandIds } from '@/lib/server/brandAccess'
import { dispatchOutreach, manualIdempotencyKey } from '@/lib/server/dispatch'
import { activeSequenceForLead, pauseBatch, loadBatch } from '@/lib/server/batches'
import {
  EMAIL_DELIVERY_DISABLED_MESSAGE,
  isEmailDeliveryEnabled,
} from '@/lib/safety/controls'

/**
 * Sends one optional, manual message.
 *
 * This is not a shortcut around the approved workflow. It goes through the same
 * `dispatchOutreach` pipeline as an automated sequence step, so it obeys the
 * same suppression rules, the same owner-scoped sender eligibility and the same
 * shared daily threshold. What it does *not* require is a batch: the caller's
 * explicit confirmation is the approval for this one message.
 *
 * Two things this route fixes from the earlier implementation:
 *
 *  - an admin acting for a member may no longer use an unrelated member's
 *    sender; eligibility is judged against the **lead owner**;
 *  - a one-off can no longer be sent silently while a sequence is still running
 *    for that lead — the caller must explicitly pause it.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  if (!isEmailDeliveryEnabled()) {
    return errorResponse(EMAIL_DELIVERY_DISABLED_MESSAGE, 503)
  }

  return withActor(async (req, actor) => {
    const lead = await prisma.lead.findFirst({
      where: { id: params.id, workspaceId: actor.workspaceId },
      select: { id: true, ownerId: true, workspaceId: true, brandId: true },
    })
    if (!lead) return notFoundResponse('Lead')

    // Both checks, in order and independently: the brand must be one the caller
    // may work in, and — for a member — the lead must be theirs. A lead failing
    // either reads as 404, so a colleague's pipeline cannot be probed.
    const brandIds = await listAccessibleBrandIds(actor, { includeArchived: true })
    if (!canAccessBrandRecord(actor, brandIds, lead)) return notFoundResponse('Lead')

    const body = await readJson(req)
    const senderAccountId = str(body, 'senderAccountId')
    const subject = str(body, 'subject')
    const messageBody = str(body, 'body')

    if (!senderAccountId) return errorResponse('senderAccountId is required')
    if (!subject?.trim()) return errorResponse('Subject is required')
    if (!messageBody?.trim()) return errorResponse('Body is required')

    // Never let a one-off quietly overlap automated outreach to the same lead.
    const active = await activeSequenceForLead(lead.id, actor.workspaceId)
    if (active && !bool(body, 'pauseSequence')) {
      return errorResponse(
        `“${active.name}” is still sending to this lead. Pause that sequence first, or confirm ` +
          'pausing it, so the lead does not receive both.',
        409,
      )
    }
    if (active && bool(body, 'pauseSequence')) {
      const batch = await loadBatch(active.id, actor.workspaceId)
      if (batch) await pauseBatch(batch)
    }

    // A caller-supplied nonce makes a retried submit idempotent; without one a
    // fresh key is generated so each deliberate press sends once.
    const nonce = str(body, 'idempotencyNonce') ?? crypto.randomUUID()

    const result = await dispatchOutreach({
      workspaceId: actor.workspaceId,
      // Taken from the lead, never from the request body: the identity a
      // message goes out under follows the relationship, not the caller.
      brandId: lead.brandId,
      // The outreach belongs to the lead's owner even when an admin sends it.
      ownerId: lead.ownerId,
      actingUserId: actor.userId === lead.ownerId ? null : actor.userId,
      leadId: lead.id,
      senderAccountId,
      subject,
      body: messageBody,
      source: EmailSource.MANUAL,
      idempotencyKey: manualIdempotencyKey(lead.id, actor.userId, nonce),
    })

    if (!result.ok) {
      const status =
        result.reason === 'SENDER_NOT_ASSIGNED'
          ? 403
          : result.reason === 'SENDER_NOT_FOUND'
            ? 404
            : result.reason === 'PROVIDER_UNCERTAIN'
              ? 202
              : 422
      // 202 for an uncertain outcome: the request was accepted, but delivery is
      // genuinely unknown and must be reconciled rather than retried.
      if (status === 202) {
        return successResponse(
          { emailLogId: result.emailLogId, outcome: result.outcome, message: result.error },
          202,
        )
      }
      return errorResponse(result.error ?? 'Send failed', status)
    }

    return successResponse({
      emailLogId: result.emailLogId,
      messageId: result.providerMessageId,
      provider: result.provider,
      sequencePaused: Boolean(active && bool(body, 'pauseSequence')),
    })
  })(request)
}
