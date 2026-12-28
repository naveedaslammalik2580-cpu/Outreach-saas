/**
 * Uncertain-delivery reconciliation.
 *
 * An EmailLog claim is `SCHEDULED + UNCERTAIN` while the provider request
 * may still be in flight, and `FAILED + UNCERTAIN` once dispatch finalised
 * an ambiguous outcome. Only the second — or a claim old enough that no
 * provider call can still be running — is genuinely unresolved and may be
 * reconciled by an administrator. Reconciling an active claim races the
 * live dispatch: its conditional finalise is fenced out, but its quota,
 * step and notification side effects would still run and disagree with
 * the admin's resolution.
 *
 * Provider calls are bounded at 30s (refresh) + 30s (send); eligibility
 * checks and finalisation add database time, not minutes. Ten minutes is
 * therefore safely beyond any live attempt, while still recovering a
 * crashed sender's claim the same working day. Elapsed time is never
 * treated as proof of non-delivery — it only makes the attempt eligible
 * for evidence-based manual resolution.
 */
import { BatchState, RecipientStepState, SendOutcome, WorkItemState } from '@prisma/client'
import { prisma } from '@/lib/db/client'
import { releaseDispatchCapacity, workspaceDay } from './quota'
import { recordStepSent, settleBatchCompletion } from './batches'

export const UNCERTAIN_CLAIM_RECOVERY_MS = 10 * 60 * 1000

export type UncertainClaimState = 'ACTIVE' | 'ABANDONED' | 'CONFIRMED_UNCERTAIN'

export function uncertainClaimState(
  log: { status: string; createdAt: Date },
  now: Date = new Date(),
): UncertainClaimState {
  if (log.status !== 'SCHEDULED') return 'CONFIRMED_UNCERTAIN'
  return now.getTime() - log.createdAt.getTime() >= UNCERTAIN_CLAIM_RECOVERY_MS
    ? 'ABANDONED'
    : 'ACTIVE'
}

/** Prisma where-fragment: only genuinely unresolved deliveries. */
export function reconcilableUncertainWhere(now: Date = new Date()) {
  return {
    outcome: SendOutcome.UNCERTAIN,
    OR: [
      { status: 'FAILED' as const },
      {
        status: 'SCHEDULED' as const,
        createdAt: { lte: new Date(now.getTime() - UNCERTAIN_CLAIM_RECOVERY_MS) },
      },
    ],
  }
}

export type ResolveUncertainResult =
  | { ok: true; id: string; resolution: 'ACCEPTED' | 'NOT_SENT' }
  | { ok: false; reason: 'NOT_FOUND' | 'NOT_UNCERTAIN' | 'ACTIVE_CLAIM' | 'ALREADY_RESOLVED' }

/**
 * Resolves one uncertain send in a single transaction: log transition,
 * quota release (NOT_SENT only, exactly once — only the conditional-update
 * winner reaches it), batch step/work-item settlement, follow-up
 * restoration, batch completion and the evidence activity record either
 * all land or none do. A partial failure leaves the log UNCERTAIN and the
 * resolution safely retryable.
 */
export async function resolveUncertainSend(input: {
  id: string
  workspaceId: string
  actorUserId: string
  resolution: 'ACCEPTED' | 'NOT_SENT'
  note: string
  providerMessageId?: string | null
  now?: Date
}): Promise<ResolveUncertainResult> {
  const now = input.now ?? new Date()
  const accepted = input.resolution === 'ACCEPTED'

  return prisma.$transaction(async (tx) => {
    const log = await tx.emailLog.findFirst({
      where: { id: input.id, workspaceId: input.workspaceId },
      select: {
        id: true, status: true, outcome: true, leadId: true, brandId: true,
        batchId: true, batchStepNumber: true, senderAccountId: true,
        uncertainAt: true, createdAt: true, provider: true,
      },
    })
    if (!log) return { ok: false, reason: 'NOT_FOUND' } as const
    if (log.outcome !== SendOutcome.UNCERTAIN) {
      return { ok: false, reason: 'NOT_UNCERTAIN' } as const
    }
    if (uncertainClaimState(log, now) === 'ACTIVE') {
      return { ok: false, reason: 'ACTIVE_CLAIM' } as const
    }

    if (log.batchId && log.batchStepNumber) {
      const live = await tx.sendWorkItem.findFirst({
        where: {
          workspaceId: input.workspaceId, batchId: log.batchId, leadId: log.leadId,
          batchStepNumber: log.batchStepNumber, state: WorkItemState.CLAIMED,
          leaseExpiresAt: { gt: now },
        },
        select: { id: true },
      })
      if (live) return { ok: false, reason: 'ACTIVE_CLAIM' } as const
    }

    // The eligibility predicate rides inside the conditional update, so a
    // claim that became active again (it cannot) or was resolved by another
    // admin between the read and this write matches zero rows.
    const updated = await tx.emailLog.updateMany({
      where: {
        id: log.id,
        workspaceId: input.workspaceId,
        ...reconcilableUncertainWhere(now),
      },
      data: accepted
        ? {
            status: 'SENT',
            outcome: SendOutcome.ACCEPTED,
            uncertainAt: null,
            provider: log.provider ?? 'gmail',
            ...(input.providerMessageId
              ? { providerMessageId: input.providerMessageId }
              : {}),
          }
        : { status: 'FAILED', outcome: SendOutcome.FAILED, uncertainAt: null },
    })
    if (updated.count !== 1) return { ok: false, reason: 'ALREADY_RESOLVED' } as const

    if (!accepted && log.senderAccountId) {
      // Give back the reservation held since the attempt, on the
      // workspace-local day the claim was created (the reservation day).
      // Inside the transaction: a failure here rolls the whole resolution
      // back instead of leaking the reservation with the log resolved.
      const workspace = await tx.workspace.findUnique({
        where: { id: input.workspaceId },
        select: { timezone: true },
      })
      await releaseDispatchCapacity(
        {
          sender: {
            workspaceId: input.workspaceId,
            senderAccountId: log.senderAccountId,
            day: workspaceDay(log.createdAt, workspace?.timezone ?? 'UTC'),
            limit: 0,
          },
        },
        tx as never,
      )
    }

    if (log.batchId && log.batchStepNumber) {
      const recipient = await tx.batchRecipient.findFirst({
        where: { batchId: log.batchId, leadId: log.leadId },
        select: { id: true },
      })
      if (recipient) {
        if (accepted) {
          // Follow-ups skipped only because this step was uncertain come
          // back before recordStepSent schedules the next one — otherwise
          // an accepted reconciliation silently ends the sequence.
          const restored = await tx.batchRecipientStep.updateMany({
            where: {
              recipientId: recipient.id,
              stepNumber: { gt: log.batchStepNumber },
              state: RecipientStepState.SKIPPED,
              stopReason: 'PREVIOUS_STEP_FAILED',
            },
            data: { state: RecipientStepState.PENDING, stopReason: null, dueAt: null },
          })
          await tx.batchRecipientStep.updateMany({
            where: {
              recipientId: recipient.id,
              stepNumber: log.batchStepNumber,
              state: RecipientStepState.FAILED,
            },
            data: { state: RecipientStepState.PENDING, stopReason: null },
          })
          // The uncertain step may have been the last outstanding work.
          // Reopen only if a follow-up was actually restored.
          if (restored.count > 0) {
            await tx.outreachBatch.updateMany({
              where: { id: log.batchId, workspaceId: input.workspaceId, state: BatchState.COMPLETED },
              data: { state: BatchState.SCHEDULED },
            })
          }
          await recordStepSent(
            {
              recipientId: recipient.id,
              stepNumber: log.batchStepNumber,
              emailLogId: log.id,
              acceptedAt: log.uncertainAt ?? log.createdAt,
            },
            tx as never,
          )
          await tx.sendWorkItem.updateMany({
            where: { emailLogId: log.id, state: WorkItemState.UNCERTAIN },
            data: { state: WorkItemState.SUCCEEDED, lastError: null },
          })
        } else {
          await tx.batchRecipientStep.updateMany({
            where: {
              recipientId: recipient.id,
              stepNumber: log.batchStepNumber,
              state: RecipientStepState.FAILED,
            },
            data: {
              state: RecipientStepState.PENDING,
              stopReason: null,
              dueAt: now,
              emailLogId: null,
            },
          })
          await tx.batchRecipientStep.updateMany({
            where: {
              recipientId: recipient.id,
              stepNumber: { gt: log.batchStepNumber },
              state: RecipientStepState.SKIPPED,
              stopReason: 'PREVIOUS_STEP_FAILED',
            },
            data: { state: RecipientStepState.PENDING, stopReason: null, dueAt: null },
          })
          // The uncertain work item is cancelled; enqueueDueWork reactivates
          // it with a fresh attempt key when the batch is active. A batch
          // that completed only because of the uncertain step reopens —
          // but a user-paused or cancelled batch never does.
          await tx.sendWorkItem.updateMany({
            where: { emailLogId: log.id, state: WorkItemState.UNCERTAIN },
            data: { state: WorkItemState.CANCELLED, lastError: 'Resolved NOT_SENT; requeue' },
          })
          await tx.outreachBatch.updateMany({
            where: { id: log.batchId, state: BatchState.COMPLETED },
            data: { state: BatchState.SCHEDULED },
          })
        }
        await settleBatchCompletion(log.batchId, tx as never)
      }
    }

    // Evidence, in the same transaction, stored in full. If this write
    // fails the resolution rolls back rather than succeeding without its
    // audit record.
    await tx.activityLog.create({
      data: {
        action: `UNCERTAIN_SEND_RESOLVED_${input.resolution}`,
        description: `Uncertain send ${log.id} resolved as ${input.resolution}: ${input.note}`,
        userId: input.actorUserId,
        workspaceId: input.workspaceId,
        brandId: log.brandId,
        leadId: log.leadId,
      },
    })

    return { ok: true, id: log.id, resolution: input.resolution } as const
  })
}
