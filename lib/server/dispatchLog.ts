/** Claims and conditional finalization of outbound message logs. */
import { SendOutcome, type Prisma } from '@prisma/client'
import { prisma } from '@/lib/db/client'
import type { DispatchInput, DispatchResult } from './dispatch'

export interface LogFields {
  to: string
  subject: string
  body: string
  /** SCHEDULED is the claimed/in-flight state; SENT/FAILED are final. */
  status: 'SCHEDULED' | 'SENT' | 'FAILED'
  outcome: SendOutcome
  senderAccountId: string
  /// The literal from-header. Stored because `senderAccountId` is SetNull on
  /// sender deletion, and a log that no longer says who sent it is not a
  /// record of anything.
  from: string
  unsubscribeToken: string | null
  providerMessageId: string | null
  /// Ours, not the provider's. Stored alongside rather than instead of
  /// `providerMessageId`: the two answer different questions.
  rfcMessageId: string | null
  /// The token in this message's Reply-To; the primary reply-matching key.
  replyToken: string | null
  provider: string | null
  /// Frozen attribution, like `from`: which signature was in effect for this
  /// message. Recorded on failed and uncertain attempts too, because those
  /// may still have reached the recipient.
  resolvedSignatureId: string | null
  /// The `renderVersion` the signature was on at send. Together with the id
  /// this pins the message to one exact set of `SignatureAsset` pieces even
  /// after later slice runs replace them. Null on legacy signatures with no
  /// hotspots.
  resolvedSignatureVersion: number | null
}

/**
 * Creates the claimed EmailLog row. This insert is the atomic pre-send claim:
 * the unique `idempotencyKey` admits exactly one caller.
 */
export function writeLog(input: DispatchInput, fields: LogFields, reservedAt: Date, db: Prisma.TransactionClient) {
  return db.emailLog.create({
    data: {
      createdAt: reservedAt,
      brandId: input.brandId,
      to: fields.to,
      subject: fields.subject,
      from: fields.from,
      body: fields.body,
      status: fields.status,
      outcome: fields.outcome,
      uncertainAt: fields.outcome === SendOutcome.UNCERTAIN ? new Date() : null,
      leadId: input.leadId,
      // Attribution is frozen here and never rewritten by later reassignment.
      sentById: input.ownerId,
      ownerId: input.ownerId,
      actingUserId: input.actingUserId ?? null,
      workspaceId: input.workspaceId,
      senderAccountId: fields.senderAccountId,
      source: input.source,
      batchId: input.batchId ?? null,
      batchStepNumber: input.batchStepNumber ?? null,
      inReplyToEmailLogId: input.inReplyToEmailLogId ?? null,
      provider: fields.provider,
      unsubscribeToken: fields.unsubscribeToken,
      providerMessageId: fields.providerMessageId,
      rfcMessageId: fields.rfcMessageId,
      replyToken: fields.replyToken,
      resolvedSignatureId: fields.resolvedSignatureId,
      resolvedSignatureVersion: fields.resolvedSignatureVersion,
      idempotencyKey: input.idempotencyKey,
    },
    select: { id: true },
  })
}

/**
 * Moves a claimed row to its final state.
 *
 * Conditional on the row still being in the claimed state
 * (SCHEDULED + UNCERTAIN), so a row already finalised — or reconciled by
 * hand — is never overwritten by a late or duplicate finalisation. If the
 * update matches nothing the claim id is still returned: the provider
 * outcome the caller is about to report is unchanged, only the record was
 * already settled by someone else.
 */
export async function finalizeLog(
  claimId: string,
  fields: LogFields,
): Promise<{ id: string; finalized: boolean }> {
  const { count } = await prisma.emailLog.updateMany({
    where: { id: claimId, status: 'SCHEDULED', outcome: SendOutcome.UNCERTAIN },
    data: {
      to: fields.to,
      subject: fields.subject,
      body: fields.body,
      status: fields.status,
      outcome: fields.outcome,
      uncertainAt: fields.outcome === SendOutcome.UNCERTAIN ? new Date() : null,
      senderAccountId: fields.senderAccountId,
      from: fields.from,
      provider: fields.provider,
      unsubscribeToken: fields.unsubscribeToken,
      providerMessageId: fields.providerMessageId,
      rfcMessageId: fields.rfcMessageId,
      replyToken: fields.replyToken,
      resolvedSignatureId: fields.resolvedSignatureId,
      resolvedSignatureVersion: fields.resolvedSignatureVersion,
    },
  })
  if (count === 0) {
    console.warn(`[dispatch] claim ${claimId} was already finalised; leaving the existing record untouched`)
  }
  return { id: claimId, finalized: count === 1 }
}

/** The already-claimed/finalised row for this logical send, if one exists. */
export function findExistingLog(input: DispatchInput, db: Prisma.TransactionClient = prisma) {
  return db.emailLog.findUnique({
    where: { idempotencyKey: input.idempotencyKey, workspaceId: input.workspaceId, brandId: input.brandId, leadId: input.leadId, ownerId: input.ownerId },
    select: {
      id: true, status: true, outcome: true, providerMessageId: true,
      subject: true, body: true, senderAccountId: true, to: true,
    },
  })
}

/** Window in which an identical manual message needs explicit confirmation. */
export const MANUAL_DUPLICATE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000

/**
 * A recent accepted/uncertain manual send of the identical rendered message
 * to the same lead, by the same owner through the same sender. Scoped to
 * the caller's own workspace/brand/lead/owner, so it can never reveal
 * another user's history. A definite FAILED attempt does not count: the
 * provider proved it never went out, so resending it is not a duplicate.
 */
export function findRecentIdenticalManualSend(
  input: DispatchInput,
  message: { subject: string; body: string; senderAccountId: string; to: string },
  db: Prisma.TransactionClient,
) {
  return db.emailLog.findFirst({
    where: {
      workspaceId: input.workspaceId,
      brandId: input.brandId,
      leadId: input.leadId,
      ownerId: input.ownerId,
      senderAccountId: message.senderAccountId,
      subject: message.subject,
      body: message.body,
      to: message.to,
      OR: input.confirmDuplicate ? [{ outcome: SendOutcome.UNCERTAIN }] : [
        { outcome: SendOutcome.UNCERTAIN },
        { outcome: SendOutcome.ACCEPTED, createdAt: { gte: new Date(Date.now() - MANUAL_DUPLICATE_WINDOW_MS) } },
      ],
      idempotencyKey: { not: input.idempotencyKey },
    },
    select: { id: true, outcome: true },
    orderBy: { createdAt: 'desc' },
  })
}

/**
 * The result for a replay or a claim loser: the original row's outcome,
 * never a second send. A row still in the claimed state (SCHEDULED +
 * UNCERTAIN) is in flight or was abandoned by a crash after possible
 * provider acceptance — either way it is UNCERTAIN and must be reconciled,
 * not resent.
 */
export function existingResult(existing: {
  id: string
  status: string
  outcome: SendOutcome
  providerMessageId: string | null
}): DispatchResult {
  if (existing.outcome === SendOutcome.UNCERTAIN) {
    return {
      ok: false,
      outcome: SendOutcome.UNCERTAIN,
      emailLogId: existing.id,
      reason: 'PROVIDER_UNCERTAIN',
      error:
        existing.status === 'SCHEDULED'
          ? 'This message is already being sent (or its sender stopped before confirming it). ' +
            'It is recorded as uncertain and will be reconciled before any resend.'
          : 'The provider did not confirm this message. It is recorded as uncertain and will be ' +
            'reconciled before any resend.',
    }
  }
  if (existing.outcome === SendOutcome.FAILED) {
    // The original failure reason was not stored on the log, so it cannot be
    // replayed. PREVIOUS_ATTEMPT_FAILED says exactly that: the provider
    // definitively rejected the previous attempt (so a new attempt under a
    // new key cannot duplicate it), but why it failed is unknown here.
    return {
      ok: false,
      outcome: SendOutcome.FAILED,
      emailLogId: existing.id,
      reason: 'PREVIOUS_ATTEMPT_FAILED',
      error:
        'A previous attempt to send this message failed, and the original failure reason ' +
        'was not stored. This replay did not send the message again.',
    }
  }
  return {
    ok: existing.outcome === SendOutcome.ACCEPTED,
    outcome: existing.outcome,
    emailLogId: existing.id,
    providerMessageId: existing.providerMessageId ?? undefined,
  }
}
