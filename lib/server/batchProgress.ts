/** Persist recipient progress and settle batches after terminal steps. */
import { BatchState, RecipientStepState, WorkItemState, type Prisma } from '@prisma/client'
import { prisma } from '@/lib/db/client'
import { dueAfter } from '@/lib/workflow/sequence'
import { notifyOwnerAndAdmins } from './notifications'

/** States settleBatchCompletion may move to COMPLETED (never DRAFT/CANCELLED). */
const COMPLETABLE: BatchState[] = [
  BatchState.SCHEDULED,
  BatchState.SENDING,
  BatchState.APPROVED,
  BatchState.PAUSED_BY_USER,
  BatchState.PAUSED_SENDER_CHANGE_REQUIRED,
]

/**
 * Marks a step sent and schedules the next one.
 *
 * The follow-up clock starts from the accepted send, not from import or
 * approval, so "3 days after the last email" means what a user expects.
 */
export async function recordStepSent(
  input: {
    recipientId: string
    stepNumber: number
    emailLogId: string
    acceptedAt: Date
  },
  db: Prisma.TransactionClient | typeof prisma = prisma,
): Promise<void> {
  const recipient = await db.batchRecipient.findUnique({
    where: { id: input.recipientId },
    include: { batch: { include: { steps: true } }, steps: true },
  })
  if (!recipient) return

  // A PENDING step becomes SENT. The one repair allowed is a step skipped
  // only because the batch was cancelled while this send was already in
  // flight and Gmail accepted it: history must say SENT, without reopening
  // the batch or scheduling follow-ups (guarded below). Reply/unsubscribe
  // skips and FAILED steps are never resurrected here.
  const batchState = (recipient.batch as { state?: string }).state
  const claimed = await db.batchRecipientStep.updateMany({
    where: {
      recipientId: input.recipientId,
      stepNumber: input.stepNumber,
      OR: [
        { state: RecipientStepState.PENDING },
        ...(batchState === BatchState.CANCELLED
          ? [{ state: RecipientStepState.SKIPPED, stopReason: 'BATCH_CANCELLED' }]
          : []),
      ],
    },
    data: {
      state: RecipientStepState.SENT,
      emailLogId: input.emailLogId,
      sentAt: input.acceptedAt,
      stopReason: null,
    },
  })
  if (claimed.count === 0) return

  if (batchState === BatchState.CANCELLED) return
  const next = recipient.batch.steps.find((s) => s.stepNumber === input.stepNumber + 1)
  if (next) {
    // Only schedule a next step that is still PENDING and not already timed.
    await db.batchRecipientStep.updateMany({
      where: {
        recipientId: input.recipientId,
        stepNumber: next.stepNumber,
        state: RecipientStepState.PENDING,
        dueAt: null,
      },
      data: { dueAt: new Date(dueAfter(input.acceptedAt, next.delayDays)) },
    })
  }

  await settleBatchCompletion(recipient.batchId, db)
}

/**
 * Stops every step a lead has not yet received.
 *
 * Used when a lead replies, unsubscribes, complains or is suppressed. Already
 * sent history is untouched; only pending work is cancelled.
 */
export async function stopSequencesForLead(
  leadId: string,
  workspaceId: string,
  reason: string,
): Promise<number> {
  // Confirm the lead is this workspace's before touching anything. The callers
  // have already established that, but this function cancels scheduled work and
  // should not depend on every future caller getting the pairing right.
  const lead = await prisma.lead.findFirst({
    where: { id: leadId, workspaceId },
    select: { id: true },
  })
  if (!lead) return 0

  // Standalone follow-ups first, and deliberately before the early return
  // below. A lead can have reminders without ever having been in a batch, and
  // those used to survive a reply entirely: the sequence steps stopped, the
  // work items were cancelled, and the person was still chased by a follow-up
  // that the customer's own answer should have closed.
  //
  // `done` is the only terminal state this model has — there is no separate
  // cancelled flag — so a pending follow-up is completed with the moment the
  // reply arrived. Already-completed rows are excluded, so historical
  // follow-ups keep the time they were genuinely dealt with, and the filter is
  // pinned to this one lead, which belongs to exactly one owner and workspace.
  await prisma.followUp.updateMany({
    where: { leadId: lead.id, done: false },
    data: { done: true, completedAt: new Date() },
  })

  // #37: stop campaign enrolments too — a replied/unsubscribed lead must not
  // receive a campaign send just because sequences were stopped. Done before
  // the no-recipients early return: a lead can be in a campaign only.
  await prisma.campaignLead.updateMany({
    where: { leadId, status: 'PENDING', campaign: { workspaceId } },
    data: {
      status: /UNSUBSCRIB|SUPPRESS|COMPLAIN/i.test(reason) ? 'UNSUBSCRIBED' : 'FAILED',
    },
  })

  const recipients = await prisma.batchRecipient.findMany({
    where: { leadId, batch: { workspaceId } },
    select: { id: true, batchId: true },
  })
  if (recipients.length === 0) return 0

  const ids = recipients.map((r) => r.id)
  const [stepUpdate] = await prisma.$transaction([
    prisma.batchRecipientStep.updateMany({
      where: { recipientId: { in: ids }, state: RecipientStepState.PENDING },
      data: { state: RecipientStepState.SKIPPED, stopReason: reason },
    }),
    // #37: CLAIMED work is cancelled as well as PENDING. The worker's
    // conditional finish (claimedBy + CLAIMED) then matches zero rows, and
    // its pre-send fence/reply re-check stops a send that has not happened
    // yet. A provider call already in flight cannot be recalled — that
    // residual race is inherent and unchanged.
    prisma.sendWorkItem.updateMany({
      where: { leadId, state: { in: [WorkItemState.PENDING, WorkItemState.CLAIMED] } },
      data: { state: WorkItemState.CANCELLED, lastError: reason, claimedBy: null, leaseExpiresAt: null },
    }),
    prisma.batchRecipient.updateMany({ where: { id: { in: ids } }, data: { stopReason: reason } }),
  ])

  for (const batchId of new Set(recipients.map((r) => r.batchId))) {
    await settleBatchCompletion(batchId)
  }
  return stepUpdate.count
}

/**
 * Completes a batch only when every recipient's whole sequence is terminal.
 *
 * Sending the initial email to everyone is not completion — outstanding
 * follow-ups still belong to the batch.
 */
export async function settleBatchCompletion(
  batchId: string,
  db: Prisma.TransactionClient | typeof prisma = prisma,
): Promise<void> {
  const pending = await db.batchRecipientStep.count({
    where: { recipient: { batchId }, state: RecipientStepState.PENDING },
  })
  if (pending > 0) return

  const batch = await db.outreachBatch.findUnique({
    where: { id: batchId },
    select: { id: true, name: true, state: true, workspaceId: true, ownerId: true, brandId: true },
  })
  if (!batch || !COMPLETABLE.includes(batch.state)) return

  const claimed = await db.outreachBatch.updateMany({
    where: { id: batchId, state: { in: COMPLETABLE } },
    data: { state: BatchState.COMPLETED, pausedReason: null },
  })
  if (claimed.count === 0) return

  await notifyOwnerAndAdmins({
    brandId: batch.brandId,
    workspaceId: batch.workspaceId,
    ownerId: batch.ownerId,
    type: 'SEQUENCE_COMPLETED',
    severity: 'SUCCESS',
    title: 'Sequence completed',
    message: `“${batch.name}” finished every step for every recipient.`,
    href: `/batches/${batch.id}`,
    dedupeKey: `completed:${batch.id}`,
  })
}

/** The batch, if any, still working through a sequence for this lead. */
export async function activeSequenceForLead(leadId: string, workspaceId: string) {
  return prisma.outreachBatch.findFirst({
    where: {
      workspaceId,
      state: { in: [BatchState.APPROVED, BatchState.SCHEDULED, BatchState.SENDING] },
      recipients: {
        some: { leadId, steps: { some: { state: RecipientStepState.PENDING } } },
      },
    },
    select: { id: true, name: true },
  })
}
