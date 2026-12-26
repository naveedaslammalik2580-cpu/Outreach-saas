import type { NextRequest, NextResponse } from 'next/server'
import { BatchState, RecipientStepState, SendOutcome, WorkItemState } from '@prisma/client'
import { prisma } from '@/lib/db/client'
import { successResponse, errorResponse, forbiddenResponse, notFoundResponse } from '@/lib/api/response'
import { withActor, readJson, str } from '@/lib/server/route'
import { createActivity } from '@/lib/db/activity'
import { releaseDispatchCapacity, workspaceDay } from '@/lib/server/quota'
import { recordStepSent, settleBatchCompletion } from '@/lib/server/batches'

export const dynamic = 'force-dynamic'

/**
 * Manual reconciliation of one uncertain send (admin only).
 *
 * The operator must state, with an evidence note, what the provider's own
 * records prove:
 *   - ACCEPTED: the message was accepted. The log becomes SENT/ACCEPTED and
 *     a batch step held as FAILED-uncertain is marked SENT so follow-ups
 *     continue from the original attempt time.
 *   - NOT_SENT: the provider proves non-acceptance. The log becomes
 *     FAILED, the held quota reservation is released, and a batch step is
 *     returned to PENDING (due now) so the sequence can send it — through
 *     the normal worker, with a fresh attempt key. Later steps skipped
 *     only because of the uncertain step are restored to PENDING.
 *
 * The transition is conditional on the log still being UNCERTAIN, so two
 * admins cannot resolve the same attempt twice. Every resolution writes an
 * activity record carrying the note. There is no blind retry here: without
 * evidence the attempt stays uncertain.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } },
): Promise<NextResponse> {
  return withActor(async (req, actor) => {
    if (!actor.isAdmin) return forbiddenResponse()
    const body = await readJson(req)
    const resolution = str(body, 'resolution')
    const note = str(body, 'note')?.trim()
    if (resolution !== 'ACCEPTED' && resolution !== 'NOT_SENT') {
      return errorResponse('resolution must be ACCEPTED or NOT_SENT')
    }
    if (!note || note.length < 10) {
      return errorResponse('An evidence note (at least 10 characters) is required.')
    }

    const log = await prisma.emailLog.findFirst({
      where: { id: params.id, workspaceId: actor.workspaceId },
      select: {
        id: true, outcome: true, leadId: true, brandId: true, batchId: true,
        batchStepNumber: true, senderAccountId: true, uncertainAt: true, createdAt: true,
      },
    })
    if (!log) return notFoundResponse('Email log')
    if (log.outcome !== SendOutcome.UNCERTAIN) {
      return errorResponse('This send is not awaiting reconciliation.', 409)
    }

    const accepted = resolution === 'ACCEPTED'
    const updated = await prisma.emailLog.updateMany({
      where: { id: log.id, workspaceId: actor.workspaceId, outcome: SendOutcome.UNCERTAIN },
      data: accepted
        ? { status: 'SENT', outcome: SendOutcome.ACCEPTED, uncertainAt: null }
        : { status: 'FAILED', outcome: SendOutcome.FAILED, uncertainAt: null },
    })
    if (updated.count !== 1) {
      return errorResponse('This send was already resolved.', 409)
    }

    if (!accepted && log.senderAccountId) {
      // Give back the reservation held since the uncertain attempt, on the
      // workspace-local day it was taken.
      const workspace = await prisma.workspace.findUnique({
        where: { id: actor.workspaceId },
        select: { timezone: true },
      })
      await releaseDispatchCapacity({
        sender: {
          workspaceId: actor.workspaceId,
          senderAccountId: log.senderAccountId,
          day: workspaceDay(log.uncertainAt ?? log.createdAt, workspace?.timezone ?? 'UTC'),
          limit: 0,
        },
      }).catch(() => undefined)
    }

    // Settle the batch step/work item that this attempt belonged to.
    if (log.batchId && log.batchStepNumber) {
      const recipient = await prisma.batchRecipient.findFirst({
        where: { batchId: log.batchId, leadId: log.leadId },
        select: { id: true },
      })
      if (recipient) {
        if (accepted) {
          await prisma.batchRecipientStep.updateMany({
            where: {
              recipientId: recipient.id,
              stepNumber: log.batchStepNumber,
              state: RecipientStepState.FAILED,
            },
            data: { state: RecipientStepState.PENDING, stopReason: null },
          })
          await recordStepSent({
            recipientId: recipient.id,
            stepNumber: log.batchStepNumber,
            emailLogId: log.id,
            acceptedAt: log.uncertainAt ?? log.createdAt,
          })
          await prisma.sendWorkItem.updateMany({
            where: { emailLogId: log.id, state: WorkItemState.UNCERTAIN },
            data: { state: WorkItemState.SUCCEEDED, lastError: null },
          })
        } else {
          await prisma.batchRecipientStep.updateMany({
            where: {
              recipientId: recipient.id,
              stepNumber: log.batchStepNumber,
              state: RecipientStepState.FAILED,
            },
            data: { state: RecipientStepState.PENDING, stopReason: null, dueAt: new Date(), emailLogId: null },
          })
          await prisma.batchRecipientStep.updateMany({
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
          // that completed only because of the uncertain step reopens.
          await prisma.sendWorkItem.updateMany({
            where: { emailLogId: log.id, state: WorkItemState.UNCERTAIN },
            data: { state: WorkItemState.CANCELLED, lastError: 'Resolved NOT_SENT; requeue' },
          })
          await prisma.outreachBatch.updateMany({
            where: { id: log.batchId, state: BatchState.COMPLETED },
            data: { state: BatchState.SCHEDULED },
          })
        }
        await settleBatchCompletion(log.batchId)
      }
    }

    await createActivity({
      action: `UNCERTAIN_SEND_RESOLVED_${resolution}`,
      description: `Uncertain send ${log.id} resolved as ${resolution}: ${note.slice(0, 400)}`,
      userId: actor.userId,
      workspaceId: actor.workspaceId,
      brandId: log.brandId,
      leadId: log.leadId,
    })

    return successResponse({ id: log.id, resolution })
  })(request)
}
