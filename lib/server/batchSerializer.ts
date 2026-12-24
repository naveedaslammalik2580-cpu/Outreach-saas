/**
 * Shapes a batch for the client.
 *
 * The frontend already speaks a specific contract (`lib/client/batches.ts`), so
 * the real API returns that shape rather than raw Prisma rows. Keeping the
 * mapping in one place means a schema rename cannot silently change the wire
 * format for some endpoints and not others.
 */
import { WARMUP_DAILY_CAPS, effectiveSenderDailyLimit } from '@/lib/workflow/constants'
import { BATCH_STATE_META, type BatchState } from '@/lib/workflow/types'
import { prisma } from '@/lib/db/client'
import { readSenderUsage, workspaceDay } from './quota'
import { approvalBlocker, batchNeedsReapproval, type BatchWithRelations } from './batches'

/**
 * Per-request memo for serializing several batches.
 *
 * A list serialized each batch independently, so every batch re-read the same
 * workspace timezone and re-ran identical sender-usage and approval checks —
 * 34 queries for three batches. Within one request those answers cannot
 * differ, so each is computed once per distinct key. Pass one context for a
 * whole list; a single-batch route can omit it.
 */
export interface SerializeContext {
  memo<T>(key: string, compute: () => Promise<T>): Promise<T>
}

export function createSerializeContext(): SerializeContext {
  const cache = new Map<string, Promise<unknown>>()
  return {
    memo<T>(key: string, compute: () => Promise<T>): Promise<T> {
      if (!cache.has(key)) cache.set(key, compute())
      return cache.get(key) as Promise<T>
    },
  }
}

export interface SerializeOptions {
  /**
   * Evaluate `approvalBlocker`. Defaults to true. The list endpoint passes false:
   * the check is a brand-access transaction plus a sender-eligibility lookup per
   * batch, no list view displays it, and the detail endpoint always computes it.
   */
  approvalCheck?: boolean
}

export async function serializeBatch(
  batch: BatchWithRelations,
  ctx: SerializeContext = createSerializeContext(),
  options: SerializeOptions = {},
) {
  const workspace = await ctx.memo(`tz:${batch.workspaceId}`, () =>
    prisma.workspace.findUnique({ where: { id: batch.workspaceId }, select: { timezone: true } }),
  )
  const senderAccountId = batch.senderAccountId

  // The sender's whole day, shared across users, against its enforced limit
  // (min of dailyLimit and the warmup ramp) — not this batch owner's slice.
  const senderLimit = batch.senderAccount
    ? effectiveSenderDailyLimit(batch.senderAccount)
    : WARMUP_DAILY_CAPS.COLD
  const usage = senderAccountId
    ? await ctx.memo(`usage:${batch.workspaceId}:${senderAccountId}`, () =>
        readSenderUsage(
          {
            workspaceId: batch.workspaceId,
            senderAccountId,
            day: workspaceDay(new Date(), workspace?.timezone ?? 'UTC'),
          },
          senderLimit,
        ),
      )
    : { used: 0, accepted: 0, limit: senderLimit }

  const state = batch.state as unknown as BatchState
  const meta = BATCH_STATE_META[state]

  return {
    id: batch.id,
    name: batch.name,
    state: batch.state,
    workspaceId: batch.workspaceId,
    brandId: batch.brandId,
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
    approvalBlocker: options.approvalCheck === false ? null : await approvalBlocker(batch, ctx),
    stepCount: batch.steps.length,
    dueStepCount: countDueSteps(batch.recipients),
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

/** Pending steps whose due time has passed — what "Send due" would send now. */
function countDueSteps(recipients: Array<{ steps: Array<{ state: string; dueAt: Date | null }> }>): number {
  const now = Date.now()
  return recipients.reduce(
    (n, r) => n + r.steps.filter((s) => s.state === 'PENDING' && s.dueAt && s.dueAt.getTime() <= now).length,
    0,
  )
}
