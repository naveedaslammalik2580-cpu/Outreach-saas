/**
 * Shapes a batch for the client.
 *
 * The frontend already speaks a specific contract (`lib/client/batches.ts`), so
 * the real API returns that shape rather than raw Prisma rows. Keeping the
 * mapping in one place means a schema rename cannot silently change the wire
 * format for some endpoints and not others.
 */
import { SENDER_DAILY_SUCCESS_THRESHOLD } from '@/lib/workflow/constants'
import { BATCH_STATE_META, type BatchState } from '@/lib/workflow/types'
import { prisma } from '@/lib/db/client'
import { readSenderUsage, workspaceDay } from './quota'
import { approvalBlocker, batchNeedsReapproval, type BatchWithRelations } from './batches'

export async function serializeBatch(batch: BatchWithRelations) {
  const workspace = await prisma.workspace.findUnique({
    where: { id: batch.workspaceId },
    select: { timezone: true },
  })

  const usage = batch.senderAccountId
    ? await readSenderUsage({
        workspaceId: batch.workspaceId,
        userId: batch.ownerId,
        senderAccountId: batch.senderAccountId,
        day: workspaceDay(new Date(), workspace?.timezone ?? 'UTC'),
      })
    : { used: 0, accepted: 0, limit: SENDER_DAILY_SUCCESS_THRESHOLD }

  const state = batch.state as unknown as BatchState
  const meta = BATCH_STATE_META[state]

  return {
    id: batch.id,
    name: batch.name,
    state: batch.state,
    workspaceId: batch.workspaceId,
    ownerId: batch.ownerId,
    ownerName: batch.owner.name,
    createdById: batch.createdById,
    templateId: batch.steps.find((s) => s.stepNumber === 1)?.templateId ?? null,
    subject: batch.steps.find((s) => s.stepNumber === 1)?.subject ?? '',
    body: batch.steps.find((s) => s.stepNumber === 1)?.body ?? '',
    steps: batch.steps.map((s) => ({
      id: s.id,
      stepNumber: s.stepNumber,
      delayDays: s.delayDays,
      templateId: s.templateId,
      subject: s.subject,
      body: s.body,
    })),
    senderAccountId: batch.senderAccountId,
    senderName: batch.senderAccount?.name ?? null,
    senderEmail: batch.senderAccount?.email ?? null,
    senderActive: batch.senderAccount?.isActive ?? false,
    scheduledAt: batch.scheduledAt?.toISOString() ?? null,
    approvedAt: batch.approvedAt?.toISOString() ?? null,
    approvedById: batch.approvedById,
    approvalVersion: batch.approvalVersion,
    approvedSnapshot: batch.approvedSnapshot,
    needsReapproval: batchNeedsReapproval(batch),
    pausedReason: batch.pausedReason,
    stateLabel: meta?.label ?? batch.state,
    stateDescription: meta?.description ?? '',
    approvalBlocker: await approvalBlocker(batch),
    stepCount: batch.steps.length,
    totalRecipients: batch.recipients.length,
    sentCount: batch.recipients.filter((r) => r.steps.some((s) => s.state === 'SENT')).length,
    skippedCount: batch.recipients.filter((r) =>
      r.steps.every((s) => s.state === 'SKIPPED' || s.state === 'FAILED'),
    ).length,
    failedCount: batch.recipients.filter((r) => r.steps.some((s) => s.state === 'FAILED')).length,
    dailySuccessCount: usage.used,
    dailyThreshold: usage.limit,
    createdAt: batch.createdAt.toISOString(),
    updatedAt: batch.updatedAt.toISOString(),
  }
}

export function serializeRecipient(recipient: BatchWithRelations['recipients'][number]) {
  return {
    id: recipient.id,
    batchId: recipient.batchId,
    leadId: recipient.leadId,
    leadName: recipient.leadName,
    leadEmail: recipient.leadEmail,
    leadCompany: recipient.leadCompany,
    stopReason: recipient.stopReason,
    state: recipient.steps.every((s) => s.state !== 'PENDING')
      ? recipient.steps.some((s) => s.state === 'SENT')
        ? 'SENT'
        : 'SKIPPED'
      : 'PENDING',
    emailLogId: recipient.steps.find((s) => s.emailLogId)?.emailLogId ?? null,
    sentAt: recipient.steps.find((s) => s.sentAt)?.sentAt?.toISOString() ?? null,
    steps: recipient.steps.map((s) => ({
      stepNumber: s.stepNumber,
      state: s.state,
      stopReason: s.stopReason,
      emailLogId: s.emailLogId,
      sentAt: s.sentAt?.toISOString() ?? null,
      dueAt: s.dueAt?.toISOString() ?? null,
    })),
  }
}
