import type { NextRequest, NextResponse } from 'next/server'
import { futureTime, scheduleManual } from '@/lib/server/scheduledMail'
import { isBackgroundJobsEnabled } from '@/lib/safety/controls'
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
 * Only the lead owner can send. An existing sequence requires explicit
 * confirmation before it is paused.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  if (!isEmailDeliveryEnabled()) {
    return errorResponse(EMAIL_DELIVERY_DISABLED_MESSAGE, 503)
  }

  return withActor(async (req, actor) => {
    const lead = await prisma.lead.findFirst({
      where: { id: (await params).id, workspaceId: actor.workspaceId },
      select: { id: true, ownerId: true, workspaceId: true, brandId: true },
    })
    if (!lead) return notFoundResponse('Lead')

    // Both checks, in order and independently: the brand must be one the caller
    // may work in, and — for a member — the lead must be theirs. A lead failing
    // either reads as 404, so a colleague's pipeline cannot be probed.
    const brandIds = await listAccessibleBrandIds(actor, { includeArchived: true })
    if (!canAccessBrandRecord(actor, brandIds, lead)) return notFoundResponse('Lead')
    if (actor.userId !== lead.ownerId) return errorResponse('Only the lead owner can send from their Gmail mailbox.', 403)

    const body = await readJson(req)
    const senderAccountId = str(body, 'senderAccountId')
    const subject = str(body, 'subject')
    const messageBody = str(body, 'body')

    if (!senderAccountId) return errorResponse('senderAccountId is required')
    if (!subject?.trim()) return errorResponse('Subject is required')
    if (!messageBody?.trim()) return errorResponse('Body is required')

    // The nonce is the durable identity of this logical send. It is
    // required and must be a real random token: generating a substitute
    // server-side would turn every retry into a new send, and an empty or
    // predictable nonce would collide unrelated messages forever.
    const nonce = str(body, 'idempotencyNonce')
    if (!nonce || !/^[A-Za-z0-9_-]{16,128}$/.test(nonce)) {
      return errorResponse(
        'A valid idempotency nonce is required to send. Refresh and try again.',
        400,
        'INVALID_IDEMPOTENCY_NONCE',
      )
    }
    const idempotencyKey = manualIdempotencyKey(lead.id, actor.userId, nonce)
    // A replay of an already-claimed operation must return its existing
    // result without side effects — in particular without pausing a
    // sequence again or refusing on the sequence check.
    const replay = await prisma.emailLog.findFirst({
      where: {
        idempotencyKey,
        workspaceId: actor.workspaceId,
        brandId: lead.brandId,
        leadId: lead.id,
        ownerId: lead.ownerId,
      },
      select: { id: true },
    })

    // Never let a one-off quietly overlap automated outreach to the same lead.
    const active = replay ? null : await activeSequenceForLead(lead.id, actor.workspaceId)
    if ('scheduledAt' in body) {
      const runAfter = futureTime(body.scheduledAt)
      if (!runAfter) return errorResponse('Choose a future date and time.')
      if (!isBackgroundJobsEnabled()) return errorResponse('Scheduled sending is disabled for this installation.', 503)
      if (active) return errorResponse('Pause the active sequence before scheduling an individual email.', 409)
      const result = await scheduleManual({
        workspaceId: actor.workspaceId, ownerId: actor.userId, leadId: lead.id, brandId: lead.brandId,
        senderAccountId, subject, body: messageBody, operation: idempotencyKey, runAfter,
      })
      if (!('id' in result)) return errorResponse(result.error, 409)
      return successResponse({ scheduledId: result.id, scheduledAt: runAfter.toISOString() }, 202)
    }
    if (active && !bool(body, 'pauseSequence')) {
      return errorResponse(
        `“${active.name}” is still sending to this lead. Pause that sequence first, or confirm ` +
          'pausing it, so the lead does not receive both.',
        409,
      )
    }
    if (active && bool(body, 'pauseSequence')) {
      const batch = await loadBatch(active.id, actor.workspaceId)
      if (!batch || !(await pauseBatch(batch)).ok) return errorResponse('Could not pause this sequence. Refresh and try again.', 409)
    }

    const result = await dispatchOutreach({
      workspaceId: actor.workspaceId,
      // Taken from the lead, never from the request body: the identity a
      // message goes out under follows the relationship, not the caller.
      brandId: lead.brandId,
      ownerId: lead.ownerId,
      leadId: lead.id,
      senderAccountId,
      subject,
      body: messageBody,
      source: EmailSource.MANUAL,
      idempotencyKey,
      confirmDuplicate: bool(body, 'confirmDuplicate'),
    })

    if (!result.ok) {
      const status =
        result.reason === 'SENDER_NOT_ASSIGNED'
          ? 403
          : result.reason === 'SENDER_NOT_FOUND'
            ? 404
            : result.reason === 'PROVIDER_UNCERTAIN'
              ? 202
              : result.reason === 'DUPLICATE_CONFIRMATION_REQUIRED' ||
                  result.reason === 'IDEMPOTENCY_KEY_REUSED'
                ? 409
                : 422
      // 202 for an uncertain outcome: the request was accepted, but delivery is
      // genuinely unknown and must be reconciled rather than retried.
      if (status === 202) {
        return successResponse(
          { emailLogId: result.emailLogId, outcome: result.outcome, message: result.error },
          202,
        )
      }
      return errorResponse(result.error ?? 'Send failed', status, result.reason)
    }

    return successResponse({
      emailLogId: result.emailLogId,
      messageId: result.providerMessageId,
      provider: result.provider,
      sequencePaused: Boolean(active && bool(body, 'pauseSequence')),
    })
  })(request)
}
