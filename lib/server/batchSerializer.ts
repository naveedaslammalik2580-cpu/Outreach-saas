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
import { approvedWindow, nextWindow } from '@/lib/time/sendWindow'
import { prisma } from '@/lib/db/client'
import { nextWorkspaceMidnight, readSenderUsage, workspaceDay } from './quota'
import { conflictingIds, findBatchOverlaps, approvalBlocker, batchNeedsReapproval, type BatchWithRelations } from './batches'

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
  // Older batches may still point at another brand member's sender.
  // Never read its quota or include its details in the batch response.
  const sender = batch.senderAccount?.ownerId === batch.ownerId &&
    batch.senderAccount.id === batch.senderAccountId ? batch.senderAccount : null
  const senderAccountId = sender?.id ?? null
  const senderLimit = sender ? effectiveSenderDailyLimit(sender) : WARMUP_DAILY_CAPS.COLD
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

  // Customer-facing status: what is happening and what (if anything) the
  // user must do. A quota-limited batch is waiting, not broken — it resumes
  // automatically and must never read as needing a manual sender change.
  const timezone: string = (workspace as { timezone?: string } | null)?.timezone ?? 'UTC'
  const dailyRemaining = Math.max(0, usage.limit - usage.used)
  const remainingCount = batch.recipients.reduce(
    (n: number, r: { steps: Array<{ state: string }> }) => n + r.steps.filter((step: { state: string }) => step.state === 'PENDING').length,
    0,
  )
  const mailboxConnected = sender?.mailboxConnection?.status === 'CONNECTED' &&
    sender.mailboxConnection.ownerId === batch.ownerId
  const nextWork = batch.workItems?.[0]
  const quotaWake = nextWork && nextWork.runAfter.getTime() > Date.now() &&
    (nextWork.lastError === 'SENDER_THRESHOLD_REACHED' || nextWork.lastError === 'GMAIL_DAILY_LIMIT')
    ? nextWork.runAfter
    : null
  const thresholdWaiting =
    (state === 'SCHEDULED' || state === 'SENDING') &&
    remainingCount > 0 &&
    (dailyRemaining === 0 || !!quotaWake) &&
    mailboxConnected
  const legacyThresholdPaused =
    state === 'PAUSED_SENDER_CHANGE_REQUIRED' && batch.pausedReason === 'SENDER_THRESHOLD_REACHED'
  const sendWindow = approvedWindow(batch)
  const earliest =
    thresholdWaiting || legacyThresholdPaused
      ? new Date(Math.max(
          quotaWake?.getTime() ?? 0,
          dailyRemaining === 0 || !quotaWake ? nextWorkspaceMidnight(new Date(), timezone).getTime() : 0,
          batch.scheduledAt?.getTime() ?? 0,
        ))
      : batch.scheduledAt && batch.scheduledAt.getTime() > Date.now() &&
          (state === 'SCHEDULED' || state === 'APPROVED')
        ? batch.scheduledAt
        : null
  const now = new Date()
  const pendingTimes = batch.recipients.flatMap(r => r.steps.filter(step => step.state === 'PENDING' && step.dueAt).map(step => step.dueAt!))
  const due = pendingTimes.reduce<Date | null>((first, time) => first && first < time ? first : time, null)
  const allowed = nextWindow(new Date(Math.max(earliest?.getTime() ?? 0, due?.getTime() ?? 0, now.getTime())), sendWindow)
  const waitingForWindow = !!sendWindow && allowed > now && (state === 'SENDING' || state === 'SCHEDULED')
  const nextEligibleAt = earliest || waitingForWindow ? allowed : null
  const nextEligibleLabel = nextEligibleAt
    ? new Intl.DateTimeFormat('en-GB', {
        timeZone: timezone,
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        hour: 'numeric',
        minute: '2-digit',
      }).format(nextEligibleAt)
    : null
  const needsReapproval = batchNeedsReapproval(batch)
  const statusMessage = needsReapproval
    ? 'Approval required'
    : state === 'PAUSED_BY_USER'
      ? 'Paused by you'
      : state === 'CANCELLED'
        ? 'Cancelled'
        : state === 'COMPLETED'
          ? 'Completed'
          : legacyThresholdPaused || thresholdWaiting
            ? `Waiting for daily limit reset — automatically resumes from ${nextEligibleLabel ?? 'tomorrow'} (${timezone})`
            : state === 'PAUSED_SENDER_CHANGE_REQUIRED'
              ? 'Approval required'
              : (state === 'SCHEDULED' || state === 'SENDING' || state === 'APPROVED') &&
                  batch.senderAccountId &&
                  !mailboxConnected
                ? 'Gmail reconnection required'
                : waitingForWindow
                  ? `Next sending window ${nextEligibleLabel} (${timezone})`
                : state === 'SENDING'
                  ? 'Sending now'
                  : state === 'SCHEDULED' || state === 'APPROVED'
                    ? nextEligibleLabel
                      ? `Scheduled — next send ${nextEligibleLabel} (${timezone})`
                      : 'Scheduled'
                    : (meta?.label ?? batch.state)

  const overlaps = options.approvalCheck === false ? [] : await findBatchOverlaps(prisma, batch, batch.recipients)
  const conflictIds = conflictingIds(batch.recipients, overlaps)
  return {
    id: batch.id,
    conflicts: overlaps.length ? {
      ids: conflictIds,
      canExclude: batch.approvalVersion === 0 && (state === 'DRAFT' || state === 'READY_FOR_REVIEW') &&
        conflictIds.length > 0 && conflictIds.length < batch.recipients.length,
      batches: Array.from(new Map(overlaps.filter(r => r.batch.ownerId === batch.ownerId)
        .map(r => [r.batch.id, { id: r.batch.id, name: r.batch.name }])).values()),
    } : null,
    sendWindow,
    timezone,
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
    senderAccountId,
    senderName: sender?.name ?? null,
    senderEmail: sender?.email ?? null,
    senderActive: sender?.isActive ?? false,
    scheduledAt: batch.scheduledAt?.toISOString() ?? null,
    approvedAt: batch.approvedAt?.toISOString() ?? null,
    approvedById: batch.approvedById,
    approvalVersion: batch.approvalVersion,
    approvedSnapshot: batch.senderAccountId && !sender ? null : batch.approvedSnapshot,
    needsReapproval,
    pausedReason: batch.pausedReason,
    stateLabel:
      legacyThresholdPaused || thresholdWaiting
        ? 'Waiting for daily limit reset'
        : (meta?.label ?? batch.state),
    stateDescription:
      legacyThresholdPaused || thresholdWaiting
        ? 'The daily limit for this sender was reached. Sending resumes automatically after the daily reset — no action needed.'
        : (meta?.description ?? ''),
    statusMessage,
    nextEligibleAt: nextEligibleAt?.toISOString() ?? null,
    remainingCount,
    dailyRemaining,
    approvalBlocker: options.approvalCheck === false ? null : await approvalBlocker(batch, ctx, overlaps),
    stepCount: batch.steps.length,
    dueStepCount: waitingForWindow || thresholdWaiting ? 0 : countDueSteps(batch.recipients),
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
