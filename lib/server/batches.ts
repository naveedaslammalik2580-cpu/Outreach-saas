/**
 * Batch and sequence service — the production counterpart of the client
 * contracts the frontend already speaks.
 *
 * The pure rules (snapshot fingerprint, due-time arithmetic, stop conditions)
 * live in `lib/workflow/sequence.ts` and are shared with the UI, so there is
 * exactly one definition of "is this step due" rather than a server copy that
 * can drift from what the user was shown.
 *
 * Sending never happens here. This module decides *what* should be sent and
 * enqueues durable work items; `lib/server/worker.ts` performs the sends.
 */
import { BatchState, EmailSource, RecipientStepState, SendOutcome, WorkItemState } from '@prisma/client'
import type { Prisma } from '@prisma/client'
import { approvedWindow, nextWindow, type SendWindow } from '@/lib/time/sendWindow'
import { prisma } from '@/lib/db/client'
import { MAX_SEQUENCE_STEPS, dueAfter, sequenceSnapshot } from '@/lib/workflow/sequence'
import { sequenceIdempotencyKey } from './dispatch'
import { notifyUser, notifyOwnerAndAdmins } from './notifications'
import { checkSenderEligibility, resolveDefaultSender } from './senderPolicy'
import { principalBrandAccessWithin } from './brandAccess'
import { stripC0Controls } from '@/lib/security/sanitiser'
import { captureServerError } from '@/lib/observability/capture'

/** States from which a user may pause. */
const PAUSABLE: BatchState[] = [BatchState.APPROVED, BatchState.SCHEDULED, BatchState.SENDING]
/** States in which the sequence may still be edited. */
const EDITABLE: BatchState[] = [
  BatchState.DRAFT,
  BatchState.READY_FOR_REVIEW,
  BatchState.APPROVED,
  BatchState.SCHEDULED,
  BatchState.PAUSED_BY_USER,
  BatchState.PAUSED_SENDER_CHANGE_REQUIRED,
]
const TERMINAL: BatchState[] = [BatchState.COMPLETED, BatchState.CANCELLED]
const PAUSED: BatchState[] = [BatchState.PAUSED_BY_USER, BatchState.PAUSED_SENDER_CHANGE_REQUIRED]
/** States settleBatchCompletion may move to COMPLETED (never DRAFT/CANCELLED). */
const COMPLETABLE: BatchState[] = [
  BatchState.SCHEDULED,
  BatchState.SENDING,
  BatchState.APPROVED,
  BatchState.PAUSED_BY_USER,
  BatchState.PAUSED_SENDER_CHANGE_REQUIRED,
]

const normalizeEmail = (email: string | null | undefined): string => (email ?? '').trim().toLowerCase()

/** First normalized email appearing more than once, or null. */
function duplicateEmail(emails: Iterable<string | null | undefined>): string | null {
  const seen = new Set<string>()
  for (const email of emails) {
    const normalized = normalizeEmail(email)
    if (!normalized) continue
    if (seen.has(normalized)) return normalized
    seen.add(normalized)
  }
  return null
}

export interface StepInput {
  id?: string
  delayDays?: number
  templateId?: string | null
  subject: string
  body: string
}

export type ServiceResult<T> = { ok: true; value: T } | { ok: false; status: number; error: string }

const fail = (status: number, error: string): { ok: false; status: number; error: string } => ({
  ok: false,
  status,
  error,
})

/** Fingerprint of the content currently in the batch. */
function currentSnapshot(batch: {
  steps: Array<{ stepNumber: number; delayDays: number; subject: string; body: string }>
  senderAccountId: string | null
  scheduledAt: Date | null
  brandId?: string | null
}): string {
  return sequenceSnapshot({
    steps: batch.steps.map((s) => ({
      id: '',
      stepNumber: s.stepNumber,
      delayDays: s.delayDays,
      templateId: null,
      subject: s.subject,
      body: s.body,
    })),
    senderAccountId: batch.senderAccountId,
    scheduledAt: batch.scheduledAt ? batch.scheduledAt.toISOString() : null,
    brandId: batch.brandId ?? null,
  })
}

/**
 * True when the live content no longer matches what was approved.
 *
 * Unsent work is blocked while this holds, so an edit after approval cannot
 * quietly change messages that are already queued.
 */
export function batchNeedsReapproval(batch: {
  ownerId?: string
  approvedById?: string | null
  approvedSnapshot: string | null
  steps: Array<{ stepNumber: number; delayDays: number; subject: string; body: string }>
  senderAccountId: string | null
  scheduledAt: Date | null
  brandId?: string | null
}): boolean {
  if (!batch.approvedSnapshot) return false
  if (batch.ownerId && batch.approvedById !== batch.ownerId) return true
  return currentSnapshot(batch) !== batch.approvedSnapshot
}

// A definite provider deferral leaves a FAILED log, but must not spend a
// retry. Link the next key to that log so a restart replays the same attempt.
export function workerAttemptKey(item: { idempotencyKey: string; attempts: number; emailLogId: string | null }) {
  const base = `${item.idempotencyKey}:attempt:${item.attempts}`
  return item.emailLogId ? `${base}:after:${item.emailLogId}` : base
}

export const batchInclude = {
  approvals: { orderBy: { version: 'desc' }, take: 1, select: { version: true, sequenceJson: true } },
  workItems: {
    where: { state: WorkItemState.PENDING },
    orderBy: { runAfter: 'asc' },
    take: 1,
    select: { runAfter: true, lastError: true },
  },
  steps: { orderBy: { stepNumber: 'asc' } },
  recipients: { include: { steps: { orderBy: { stepNumber: 'asc' } } } },
  senderAccount: { select: { id: true, name: true, email: true, isActive: true, dailyLimit: true, warmupStatus: true, mailboxConnection: { select: { status: true } } } },
  owner: { select: { id: true, name: true, defaultSenderAccountId: true } },
  brand: { select: { id: true, name: true, slug: true, status: true } },
} satisfies Prisma.OutreachBatchInclude

export type BatchWithRelations = Prisma.OutreachBatchGetPayload<{ include: typeof batchInclude }>

export function loadBatch(id: string, workspaceId: string) {
  return prisma.outreachBatch.findFirst({ where: { id, workspaceId }, include: batchInclude })
}

// ── creation ────────────────────────────────────────────────────────────────

/**
 * Creates a batch for one owner from leads that owner actually holds.
 *
 * Leads belonging to somebody else are not silently dropped — the whole call is
 * refused, so an attempt to enrol another member's leads fails loudly.
 */
export async function createBatch(input: {
  workspaceId: string
  brandId: string
  ownerId: string
  createdById: string
  name: string
  leadIds: string[]
}): Promise<ServiceResult<BatchWithRelations>> {
  if (!input.name.trim()) return fail(400, 'A batch name is required.')
  if (input.leadIds.length === 0) return fail(400, 'Select at least one lead.')

  const brand = await prisma.brand.findFirst({
    where: { id: input.brandId, workspaceId: input.workspaceId },
    select: { id: true, name: true, status: true },
  })
  if (!brand) return fail(404, 'Brand not found')
  if (brand.status !== 'ACTIVE') {
    return fail(409, `“${brand.name}” is archived and cannot start new outreach.`)
  }

  // The brand is part of the lead filter, not checked afterwards: a lead from
  // another brand is simply not found, and the count check below then refuses
  // the whole call rather than quietly enrolling a smaller set.
  const leads = await prisma.lead.findMany({
    where: {
      id: { in: input.leadIds },
      workspaceId: input.workspaceId,
      brandId: input.brandId,
      ownerId: input.ownerId,
    },
    select: { id: true, email: true, firstName: true, lastName: true, company: true },
  })
  if (leads.length !== new Set(input.leadIds).size) {
    return fail(400, `Every selected lead must belong to ${brand.name} and to the target user.`)
  }

  const duplicate = duplicateEmail(leads.map((lead) => lead.email))
  if (duplicate) {
    return fail(409, `${duplicate} is selected more than once. A recipient can only appear once in a batch, so they do not receive duplicate outreach.`)
  }

  const senderId = await resolveDefaultSender(input.ownerId, input.workspaceId, input.brandId)

  const batch = await prisma.outreachBatch.create({
    data: {
      name: input.name.trim(),
      state: BatchState.READY_FOR_REVIEW,
      workspaceId: input.workspaceId,
      brandId: input.brandId,
      ownerId: input.ownerId,
      createdById: input.createdById,
      senderAccountId: senderId,
      senderBrandId: senderId ? input.brandId : null,
      // Every batch starts as a single initial email; follow-ups are added in review.
      steps: { create: [{ stepNumber: 1, delayDays: 0, subject: '', body: '' }] },
      recipients: {
        create: leads.map((lead) => ({
          leadId: lead.id,
          leadEmail: lead.email,
          leadName: `${lead.firstName} ${lead.lastName}`.trim(),
          leadCompany: lead.company,
          steps: {
            create: [
              { stepNumber: 1, state: RecipientStepState.PENDING },
            ],
          },
        })),
      },
    },
    include: batchInclude,
  })

  await notifyOwnerAndAdmins({
    brandId: input.brandId,
    workspaceId: input.workspaceId,
    ownerId: input.ownerId,
    type: 'BATCH_READY_FOR_REVIEW',
    severity: 'INFO',
    title: 'Batch ready for review',
    message: `“${batch.name}” has ${leads.length} lead${leads.length === 1 ? '' : 's'} waiting for review and approval.`,
    href: `/batches/${batch.id}`,
    dedupeKey: `ready:${batch.id}`,
  })

  return { ok: true, value: batch }
}

/**
 * Adds leads to a batch that has not been approved yet.
 *
 * Appending to an approved or scheduled batch is refused: those recipients
 * would receive content nobody reviewed for them.
 */
export async function addRecipients(
  batch: BatchWithRelations,
  leadIds: string[],
): Promise<ServiceResult<BatchWithRelations>> {
  if (batch.state !== BatchState.DRAFT && batch.state !== BatchState.READY_FOR_REVIEW) {
    return fail(
      409,
      'This batch has already been approved. Create a new batch for additional leads.',
    )
  }

  // Brand-filtered as well as owner-filtered: appending a lead from a different
  // brand would put a second business identity inside one approved sequence.
  const leads = await prisma.lead.findMany({
    where: {
      id: { in: leadIds },
      workspaceId: batch.workspaceId,
      brandId: batch.brandId,
      ownerId: batch.ownerId,
    },
    select: { id: true, email: true, firstName: true, lastName: true, company: true },
  })
  if (leads.length !== new Set(leadIds).size) {
    return fail(400, "Every selected lead must belong to the batch's brand and owner.")
  }

  const already = new Set(batch.recipients.map((r) => r.leadId))
  const fresh = leads.filter((l) => !already.has(l.id))

  // A different lead row for an address already in the batch (or selected
  // twice) would send that person the sequence twice. Re-adding a lead that
  // is already enrolled stays a no-op above; only fresh rows are checked.
  const duplicate = duplicateEmail([
    ...batch.recipients.map((r) => r.leadEmail),
    ...fresh.map((l) => l.email),
  ])
  if (duplicate) {
    return fail(409, `${duplicate} is already in this batch. A recipient can only appear once in a batch, so they do not receive duplicate outreach.`)
  }

  // Re-check the pre-approval state atomically at write time: the batch may
  // have been approved since it was loaded, and appending then would enrol
  // recipients nobody reviewed. The conditional touch serializes against
  // approveBatch's own conditional update on the same row.
  let stateChanged = false
  await prisma.$transaction(async (tx) => {
    const touch = await tx.outreachBatch.updateMany({
      where: { id: batch.id, state: { in: [BatchState.DRAFT, BatchState.READY_FOR_REVIEW] } },
      data: { updatedAt: new Date() },
    })
    if (touch.count === 0) {
      stateChanged = true
      return
    }
    for (const lead of fresh) {
      await tx.batchRecipient.create({
        data: {
          batchId: batch.id,
          brandId: batch.brandId,
          leadId: lead.id,
          leadEmail: lead.email,
          leadName: `${lead.firstName} ${lead.lastName}`.trim(),
          leadCompany: lead.company,
          steps: {
            create: batch.steps.map((s) => ({
              stepNumber: s.stepNumber,
              state: RecipientStepState.PENDING,
            })),
          },
        },
      })
    }
  })
  if (stateChanged) {
    return fail(
      409,
      'This batch has already been approved. Create a new batch for additional leads.',
    )
  }

  const reloaded = await loadBatch(batch.id, batch.workspaceId)
  return { ok: true, value: reloaded as BatchWithRelations }
}

// ── sequence editing ────────────────────────────────────────────────────────

/**
 * Replaces the whole sequence.
 *
 * Whole-sequence replace covers add, edit, remove and reorder in one atomic
 * write, so there is no window where a recipient's progress rows disagree with
 * the batch's steps.
 */
export async function replaceSteps(
  batch: BatchWithRelations,
  steps: StepInput[],
): Promise<ServiceResult<BatchWithRelations>> {
  if (!EDITABLE.includes(batch.state)) {
    return fail(409, 'This batch can no longer have its sequence changed.')
  }
  if (steps.length === 0) return fail(422, 'A sequence needs at least one step.')
  if (steps.length > MAX_SEQUENCE_STEPS) {
    return fail(422, `A sequence may have at most ${MAX_SEQUENCE_STEPS} steps.`)
  }

  const normalised = steps.map((step, index) => ({
    stepNumber: index + 1,
    // Step 1 always sends at the scheduled time; later steps wait after the
    // previous accepted send.
    delayDays: index === 0 ? 0 : Math.max(1, Math.trunc(step.delayDays ?? 3)),
    templateId: step.templateId ?? null,
    subject: stripC0Controls(step.subject ?? '').trim(),
    body: stripC0Controls(step.body ?? '').trim(),
  }))

  const incomplete = normalised.find((s) => !s.subject || !s.body)
  if (incomplete) return fail(422, `Step ${incomplete.stepNumber} needs a subject and a body.`)

  const templateIds = [...new Set(normalised.flatMap(step => step.templateId ? [step.templateId] : []))]
  if (templateIds.length && await prisma.emailTemplate.count({ where: {
    id: { in: templateIds }, workspaceId: batch.workspaceId, brandId: batch.brandId, ownerId: batch.ownerId,
  } }) !== templateIds.length) return fail(404, 'Template not found')

  let stateChanged = false
  await prisma.$transaction(async (tx) => {
    // Re-check editability atomically at write time (see addRecipients).
    const touch = await tx.outreachBatch.updateMany({
      where: { id: batch.id, state: { in: EDITABLE } },
      data: { updatedAt: new Date() },
    })
    if (touch.count === 0) {
      stateChanged = true
      return
    }
    await tx.batchStep.deleteMany({ where: { batchId: batch.id } })
    await tx.batchStep.createMany({
      data: normalised.map((s) => ({ ...s, batchId: batch.id })),
    })

    // Keep each recipient's progress rows aligned, preserving anything already
    // sent so history is never rewritten by an edit.
    //
    // Two statements for the whole batch. This was a delete plus one upsert per
    // step for every recipient — thousands of round trips inside an open
    // transaction for a large batch. The upsert's `update` was empty, so it only
    // ever inserted missing rows, which is exactly `createMany` with
    // `skipDuplicates` on the (recipientId, stepNumber) unique key.
    const recipientIds = batch.recipients.map((r) => r.id)
    if (recipientIds.length) {
      await tx.batchRecipientStep.deleteMany({
        where: {
          recipientId: { in: recipientIds },
          state: RecipientStepState.PENDING,
          stepNumber: { notIn: normalised.map((s) => s.stepNumber) },
        },
      })
      await tx.batchRecipientStep.createMany({
        data: recipientIds.flatMap((recipientId) =>
          normalised.map((step) => ({ recipientId, stepNumber: step.stepNumber, brandId: batch.brandId })),
        ),
        skipDuplicates: true,
      })

      // A follow-up added after its predecessor was already sent would sit
      // PENDING with dueAt null forever — enqueueDueWork only queues timed
      // steps, and recordStepSent already ran for the predecessor. Backfill
      // from the predecessor's accepted send (grouped by resulting dueAt).
      const backfill = new Map<string, { stepNumber: number; dueAt: Date; recipientIds: string[] }>()
      for (const recipient of batch.recipients) {
        for (const step of normalised) {
          if (step.stepNumber === 1) continue
          const previous = recipient.steps.find((rs) => rs.stepNumber === step.stepNumber - 1)
          if (!previous || previous.state !== RecipientStepState.SENT || !previous.sentAt) continue
          const dueAt = new Date(dueAfter(previous.sentAt, step.delayDays))
          const key = `${step.stepNumber}:${dueAt.toISOString()}`
          const group = backfill.get(key)
          if (group) group.recipientIds.push(recipient.id)
          else backfill.set(key, { stepNumber: step.stepNumber, dueAt, recipientIds: [recipient.id] })
        }
      }
      for (const group of backfill.values()) {
        await tx.batchRecipientStep.updateMany({
          where: {
            recipientId: { in: group.recipientIds },
            stepNumber: group.stepNumber,
            state: RecipientStepState.PENDING,
            dueAt: null,
          },
          data: { dueAt: group.dueAt },
        })
      }
    }
  })

  if (stateChanged) {
    return fail(409, 'This batch can no longer have its sequence changed.')
  }

  const reloaded = (await loadBatch(batch.id, batch.workspaceId)) as BatchWithRelations

  // An edit after approval invalidates it, and any queued work is cancelled so
  // nothing unreviewed can go out.
  if (reloaded.approvedSnapshot && batchNeedsReapproval(reloaded)) {
    await prisma.sendWorkItem.updateMany({
      where: { batchId: batch.id, state: { in: [WorkItemState.PENDING, WorkItemState.CLAIMED] } },
      data: { state: WorkItemState.CANCELLED, lastError: 'Sequence edited; re-approval required' },
    })
  }

  return { ok: true, value: reloaded }
}

// ── approval ────────────────────────────────────────────────────────────────

/**
 * Cross-batch overlap blocker, or null: the same person must not be in two
 * active sequences for this brand at once — that is duplicate outreach from
 * two batches. Checked by lead id and by email address, so a second lead row
 * for the same person is caught too. Runs on the caller's client so
 * approveBatch can re-check inside its transaction.
 */
async function crossBatchOverlapBlocker(
  client: Prisma.TransactionClient | typeof prisma,
  batch: { id: string; workspaceId: string; brandId: string },
  recipients: Array<{ leadId: string; leadEmail: string | null }>,
): Promise<string | null> {
  if (recipients.length === 0) return null
  const overlap = await client.batchRecipient.findFirst({
    where: {
      brandId: batch.brandId,
      batchId: { not: batch.id },
      batch: {
        workspaceId: batch.workspaceId,
        state: {
          in: [
            BatchState.APPROVED,
            BatchState.SCHEDULED,
            BatchState.SENDING,
            BatchState.PAUSED_BY_USER,
            BatchState.PAUSED_SENDER_CHANGE_REQUIRED,
          ],
        },
      },
      OR: [
        { leadId: { in: recipients.map((r) => r.leadId) } },
        {
          leadEmail: {
            in: recipients.map((r) => normalizeEmail(r.leadEmail)).filter(Boolean),
            mode: 'insensitive',
          },
        },
      ],
      steps: { some: { state: RecipientStepState.PENDING } },
    },
    select: { leadEmail: true, batch: { select: { name: true } } },
  })
  if (!overlap) return null
  return `${overlap.leadEmail} is already in the active batch “${overlap.batch.name}”. Finish or cancel that batch before approving this one, so they do not receive duplicate outreach.`
}

/** Why the batch cannot be approved, or null when it is ready. */
export async function approvalBlocker(
  batch: BatchWithRelations,
  /** Shares identical lookups across a list; see . */
  ctx?: { memo<T>(key: string, compute: () => Promise<T>): Promise<T> },
): Promise<string | null> {
  const memo = <T,>(key: string, compute: () => Promise<T>) => (ctx ? ctx.memo(key, compute) : compute())
  if (!await memo(`brand-access:${batch.workspaceId}:${batch.ownerId}:${batch.brandId}`, () =>
    prisma.$transaction(tx => principalBrandAccessWithin(tx, batch.ownerId, batch.workspaceId, batch.brandId)))) {
    return 'The owner no longer has access to an active brand.'
  }
  const first = batch.steps.find((s) => s.stepNumber === 1)
  if (!first || !first.subject.trim() || !first.body.trim()) {
    return 'Add a subject and body before approving.'
  }
  if (!batch.scheduledAt) return 'Choose a sending date and time before approving.'
  if (batch.recipients.length === 0) return 'This batch has no recipients.'

  // Duplicate recipient addresses inside one batch (two lead rows for the
  // same person) would each receive the whole sequence.
  const duplicate = duplicateEmail(batch.recipients.map((r) => r.leadEmail))
  if (duplicate) {
    return `${duplicate} appears more than once in this batch. Remove the duplicate recipient before approving, so they do not receive duplicate outreach.`
  }

  const overlapBlocker = await crossBatchOverlapBlocker(prisma, batch, batch.recipients)
  if (overlapBlocker) return overlapBlocker

  const senderId = batch.senderAccountId ?? batch.owner.defaultSenderAccountId
  if (!senderId) {
    return 'Choose your connected Gmail sender before approving this batch.'
  }

  const workspace = await memo(`tz:${batch.workspaceId}`, () => prisma.workspace.findUnique({
    where: { id: batch.workspaceId },
    select: { timezone: true },
  }))
  const check = await memo(`sender-eligibility:${batch.workspaceId}:${batch.ownerId}:${batch.brandId}:${senderId}`, () => checkSenderEligibility({
    senderAccountId: senderId,
    ownerId: batch.ownerId,
    workspaceId: batch.workspaceId,
    brandId: batch.brandId,
    timezone: workspace?.timezone ?? 'UTC',
  }))
  // A sender at its daily threshold does not block approval — the batch simply
  // pauses when it reaches the limit — but the other reasons do.
  if (!check.ok && check.reason !== 'SENDER_THRESHOLD_REACHED') {
    return check.message ?? 'The assigned sender account cannot be used.'
  }
  return null
}

/**
 * Approves the batch and queues the first step for every recipient.
 *
 * Idempotent: approving an already-approved batch whose content has not
 * changed returns the same state without re-stamping or re-notifying.
 */
export async function approveBatch(
  batch: BatchWithRelations,
  approvedById: string,
  window?: SendWindow | null,
): Promise<ServiceResult<BatchWithRelations>> {
  if (approvedById !== batch.ownerId) return fail(403, 'Only the Gmail owner can approve this batch.')
  const unchanged =
    (batch.state === BatchState.APPROVED || batch.state === BatchState.SCHEDULED) &&
    !batchNeedsReapproval(batch)
  const sendWindow = window === undefined ? approvedWindow(batch) : window
  if (unchanged && JSON.stringify(sendWindow) !== JSON.stringify(approvedWindow(batch))) {
    return fail(409, 'This batch is already approved. Review the existing schedule first.')
  }
  if (unchanged) return { ok: true, value: batch }

  if (TERMINAL.includes(batch.state)) {
    return fail(409, 'This batch has already finished.')
  }

  const senderId = batch.senderAccountId ?? batch.owner.defaultSenderAccountId
  if (senderId && senderId !== batch.senderAccountId) {
    const stamped = await prisma.outreachBatch.updateMany({
      where: { id: batch.id, state: { notIn: TERMINAL } },
      data: { senderAccountId: senderId, senderBrandId: batch.brandId },
    })
    if (stamped.count === 0) return fail(409, 'This batch has already finished.')
    batch = (await loadBatch(batch.id, batch.workspaceId)) as BatchWithRelations
  }

  const blocker = await approvalBlocker(batch)
  if (blocker) return fail(422, blocker)

  const snapshot = currentSnapshot(batch)
  const version = batch.approvalVersion + 1

  let conflict = false
  let overlapBlocker: string | null = null
  try {
    await prisma.$transaction(async (tx) => {
      if (!await principalBrandAccessWithin(tx, approvedById, batch.workspaceId, batch.brandId) ||
          !await principalBrandAccessWithin(tx, batch.ownerId, batch.workspaceId, batch.brandId)) throw new Error('Brand unavailable')
      // Recipients as they are now, not as loaded: step-1 timing below must
      // cover everyone currently in the batch.
      const recipients = await tx.batchRecipient.findMany({
        where: { batchId: batch.id },
        select: { id: true, leadId: true, leadEmail: true },
      })
      // Re-check cross-batch overlap inside the transaction, before any
      // write: another batch for the same person may have been approved
      // after approvalBlocker ran above (sequential double-approve).
      overlapBlocker = await crossBatchOverlapBlocker(tx, batch, recipients)
      if (overlapBlocker) return
      // Conditional on the approval version we read and a non-terminal state:
      // a concurrent approval (or a cancel/complete) since the load must not
      // be overwritten, and must not fall through to the BatchApproval
      // unique key.
      const claimed = await tx.outreachBatch.updateMany({
        where: { id: batch.id, approvalVersion: batch.approvalVersion, state: { notIn: TERMINAL } },
        data: {
          state: BatchState.SCHEDULED,
          approvedAt: new Date(),
          approvedById,
          approvedSnapshot: snapshot,
          approvalVersion: version,
          pausedReason: null,
        },
      })
      if (claimed.count === 0) {
        conflict = true
        return
      }
      // An immutable record of exactly what was signed off.
      await tx.batchApproval.create({
        data: {
          batchId: batch.id,
          version,
          snapshot,
          approvedById,
          sequenceJson: batch.steps.map((s, index) => ({
            ...(index === 0 && sendWindow ? { sendWindow } : {}),
            stepNumber: s.stepNumber,
            delayDays: s.delayDays,
            subject: stripC0Controls(s.subject),
            body: stripC0Controls(s.body),
          })) as unknown as Prisma.InputJsonValue,
        },
      })
      // Step 1 becomes due at the scheduled time; later steps wait for it.
      // One statement for every current recipient, rather than one each.
      await tx.batchRecipientStep.updateMany({
        where: {
          recipientId: { in: recipients.map((r) => r.id) },
          stepNumber: 1,
          state: RecipientStepState.PENDING,
        },
        data: { dueAt: batch.scheduledAt },
      })
    })
  } catch (error) {
    // A BatchApproval row for this version already exists (a concurrent
    // approval won the race in a way the conditional update did not see).
    // That is a conflict to report, not a 500.
    if ((error as { code?: string })?.code !== 'P2002') throw error
    conflict = true
  }

  if (overlapBlocker) return fail(422, overlapBlocker)

  if (conflict) {
    const current = await loadBatch(batch.id, batch.workspaceId)
    // Double-approve of the same snapshot is idempotent: the approval the
    // caller asked for is already in force.
    if (
      current &&
      current.approvedSnapshot === snapshot &&
      current.approvalVersion === version &&
      JSON.stringify(approvedWindow(current)) === JSON.stringify(sendWindow) &&
      !TERMINAL.includes(current.state)
    ) {
      await enqueueDueWork(current)
      return { ok: true, value: current }
    }
    return fail(409, 'This batch changed while it was being approved. Reload it and try again.')
  }

  const approved = (await loadBatch(batch.id, batch.workspaceId)) as BatchWithRelations
  await enqueueDueWork(approved)

  await notifyOwnerAndAdmins({
    brandId: batch.brandId,
    workspaceId: batch.workspaceId,
    ownerId: batch.ownerId,
    type: 'BATCH_APPROVED',
    severity: 'SUCCESS',
    title: 'Batch approved and scheduled',
    message: `“${batch.name}” was approved and is scheduled for ${batch.scheduledAt?.toISOString() ?? 'its start time'}.`,
    href: `/batches/${batch.id}`,
    dedupeKey: `approved:${batch.id}:v${version}`,
  })

  return { ok: true, value: approved }
}

// ── lifecycle ───────────────────────────────────────────────────────────────

export async function pauseBatch(batch: BatchWithRelations): Promise<ServiceResult<BatchWithRelations>> {
  if (!PAUSABLE.includes(batch.state)) {
    return fail(409, 'This batch cannot be paused from its current state.')
  }
  let stateChanged = false
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.outreachBatch.updateMany({
      where: { id: batch.id, state: { in: PAUSABLE } },
      data: { state: BatchState.PAUSED_BY_USER, pausedReason: 'BATCH_PAUSED_BY_USER' },
    })
    if (claimed.count === 0) {
      stateChanged = true
      return
    }
    // Queued work stops with the batch — CLAIMED included, so a step claimed
    // but not yet dispatched cannot send after the pause. Resume reactivates
    // these rows via enqueueDueWork; the steps themselves stay PENDING.
    await tx.sendWorkItem.updateMany({
      where: { batchId: batch.id, state: { in: [WorkItemState.PENDING, WorkItemState.CLAIMED] } },
      data: {
        state: WorkItemState.CANCELLED,
        // Preserve any existing provider backoff and its reason.
        claimedBy: null,
        leaseExpiresAt: null,
      },
    })
  })
  if (stateChanged) {
    return fail(409, 'This batch cannot be paused from its current state.')
  }
  return { ok: true, value: (await loadBatch(batch.id, batch.workspaceId)) as BatchWithRelations }
}

/**
 * Resumes a paused batch.
 *
 * A pause the user chose is never lifted by the daily reset: resuming is always
 * an explicit action, and a threshold pause additionally requires that the
 * sender actually has capacity again.
 */
export async function resumeBatch(batch: BatchWithRelations): Promise<ServiceResult<BatchWithRelations>> {
  if (
    batch.state !== BatchState.PAUSED_BY_USER &&
    batch.state !== BatchState.PAUSED_SENDER_CHANGE_REQUIRED
  ) {
    return fail(409, 'This batch is not paused.')
  }
  if (batchNeedsReapproval(batch)) {
    return fail(409, 'This sequence changed after approval. Approve it again before resuming.')
  }

  if (batch.state === BatchState.PAUSED_SENDER_CHANGE_REQUIRED) {
    if (!batch.senderAccountId) return fail(422, 'Choose a sender account before resuming.')
    const workspace = await prisma.workspace.findUnique({
      where: { id: batch.workspaceId },
      select: { timezone: true },
    })
    const check = await checkSenderEligibility({
      senderAccountId: batch.senderAccountId,
      ownerId: batch.ownerId,
      workspaceId: batch.workspaceId,
      timezone: workspace?.timezone ?? 'UTC',
    })
    if (!check.ok) return fail(422, check.message ?? 'This sender cannot be used right now.')
  }

  const blocker = await approvalBlocker(batch)
  if (blocker) return fail(422, blocker)

  const claimed = await prisma.outreachBatch.updateMany({
    where: { id: batch.id, state: { in: PAUSED } },
    data: { state: BatchState.SCHEDULED, pausedReason: null },
  })
  if (claimed.count === 0) return fail(409, 'This batch is not paused.')
  const resumed = (await loadBatch(batch.id, batch.workspaceId)) as BatchWithRelations
  await enqueueDueWork(resumed)
  return { ok: true, value: resumed }
}

export async function cancelBatch(batch: BatchWithRelations): Promise<ServiceResult<BatchWithRelations>> {
  if (TERMINAL.includes(batch.state)) return fail(409, 'This batch has already finished.')
  let stateChanged = false
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.outreachBatch.updateMany({
      where: { id: batch.id, state: { notIn: TERMINAL } },
      data: { state: BatchState.CANCELLED, pausedReason: null },
    })
    if (claimed.count === 0) {
      stateChanged = true
      return
    }
    await tx.sendWorkItem.updateMany({
      where: { batchId: batch.id, state: { in: [WorkItemState.PENDING, WorkItemState.CLAIMED] } },
      data: { state: WorkItemState.CANCELLED, lastError: 'Batch cancelled' },
    })
    await tx.batchRecipientStep.updateMany({
      where: { recipient: { batchId: batch.id }, state: RecipientStepState.PENDING },
      data: { state: RecipientStepState.SKIPPED, stopReason: 'BATCH_CANCELLED' },
    })
  })
  if (stateChanged) return fail(409, 'This batch has already finished.')
  return { ok: true, value: (await loadBatch(batch.id, batch.workspaceId)) as BatchWithRelations }
}

/**
 * Switches the sender a batch sends through.
 *
 * Never automatic: the user must choose. Historical attribution on already-sent
 * emails is deliberately left untouched.
 */
export async function changeSender(
  batch: BatchWithRelations,
  senderAccountId: string,
  actingUserId?: string,
): Promise<ServiceResult<BatchWithRelations>> {
  if (TERMINAL.includes(batch.state)) {
    return fail(409, 'This batch has already finished.')
  }
  const workspace = await prisma.workspace.findUnique({
    where: { id: batch.workspaceId },
    select: { timezone: true },
  })
  const check = await checkSenderEligibility({
    senderAccountId,
    actingUserId,
    ownerId: batch.ownerId,
    workspaceId: batch.workspaceId,
    brandId: batch.brandId,
    timezone: workspace?.timezone ?? 'UTC',
  })
  if (!check.ok) {
    const status = check.reason === 'SENDER_NOT_FOUND' ? 404 : check.reason === 'SENDER_NOT_ASSIGNED' ? 403 : 422
    return fail(status, check.message ?? 'That sender cannot be used.')
  }

  const parkedForReapproval = Boolean(batch.approvedSnapshot && batch.senderAccountId !== senderAccountId)
  const claimed = await prisma.outreachBatch.updateMany({
    where: { id: batch.id, state: { notIn: TERMINAL } },
    data: {
      senderAccountId,
      // Keep the mirror in step with the pointer, or the composite key would
      // reject the write.
      senderBrandId: batch.brandId,
      // #35: the sender is part of the approved snapshot, so changing it on
      // an approved batch requires explicit re-approval. Do NOT flip a
      // threshold-paused batch straight to SCHEDULED (the old behaviour):
      // enqueue/worker then refused on snapshot mismatch and the resume
      // silently dead-ended. Park it paused with a clear reason; approving
      // again (approveBatch) stamps the new sender and re-queues work.
      ...(batch.approvedSnapshot && batch.senderAccountId !== senderAccountId
        ? {
            state: BatchState.PAUSED_SENDER_CHANGE_REQUIRED,
            pausedReason: 'SENDER_CHANGED_REAPPROVAL_REQUIRED',
          }
        : batch.state === BatchState.PAUSED_SENDER_CHANGE_REQUIRED
          ? { state: BatchState.SCHEDULED, pausedReason: null }
          : {}),
    },
  })
  if (claimed.count === 0) return fail(409, 'This batch has already finished.')

  const updated = (await loadBatch(batch.id, batch.workspaceId)) as BatchWithRelations

  if (parkedForReapproval) {
    // Nothing queued under the old approval may go out; re-approval queues
    // fresh work under the new version (reactivating where keys still match).
    await prisma.sendWorkItem.updateMany({
      where: { batchId: batch.id, state: { in: [WorkItemState.PENDING, WorkItemState.CLAIMED] } },
      data: {
        state: WorkItemState.CANCELLED,
        lastError: 'Sender changed; re-approval required',
        claimedBy: null,
        leaseExpiresAt: null,
      },
    })
  } else {
    // Queued work carries the sender, so re-point anything not yet sent.
    await prisma.sendWorkItem.updateMany({
      where: { batchId: batch.id, state: WorkItemState.PENDING },
      data: { senderAccountId },
    })
  }

  await notifyUser({
    brandId: batch.brandId,
    workspaceId: batch.workspaceId,
    userId: batch.ownerId,
    type: 'SENDER_CHANGED',
    severity: 'SUCCESS',
    title: 'Sender changed',
    message: batch.approvedSnapshot && batch.senderAccountId !== senderAccountId
      ? `“${batch.name}” sender changed to ${check.sender?.name ?? 'the selected sender'}. Approve the batch again before it resumes sending.`
      : `“${batch.name}” will now send from ${check.sender?.name ?? 'the selected sender'}.`,
    href: `/batches/${batch.id}`,
    dedupeKey: `sender-changed:${batch.id}:${senderAccountId}:${Date.now()}`,
  })

  return { ok: true, value: updated }
}

// ── work scheduling ─────────────────────────────────────────────────────────

/**
 * Queues durable work for every step that is due and not already queued.
 *
 * The idempotency key is deterministic, and `SendWorkItem.idempotencyKey` is
 * unique, so calling this repeatedly (on approval, on resume, from a poller)
 * cannot enqueue the same step twice.
 */
export async function enqueueDueWork(batch: BatchWithRelations, at = new Date()): Promise<number> {
  if (batch.state !== BatchState.SCHEDULED && batch.state !== BatchState.SENDING) return 0
  if (batchNeedsReapproval(batch)) return 0
  if (!batch.senderAccountId) return 0

  const sendWindow = approvedWindow(batch)
  const stepContent = new Map(batch.steps.map((s) => [s.stepNumber, s]))
  let due: Prisma.SendWorkItemCreateManyInput[] = []
  const dueRecipientIds: string[] = []

  for (const recipient of batch.recipients) {
    const ordered = [...recipient.steps].sort((a, b) => a.stepNumber - b.stepNumber)

    for (let i = 0; i < ordered.length; i++) {
      const step = ordered[i]
      if (!step || step.state !== RecipientStepState.PENDING) continue

      // Never run ahead of an unresolved earlier step.
      const previous = i > 0 ? ordered[i - 1] : null
      if (previous && previous.state !== RecipientStepState.SENT) {
        // #34: a terminal earlier step (FAILED/SKIPPED) can never become
        // SENT, so this and later PENDING steps are skipped rather than
        // leaving the batch permanently incomplete.
        if (previous.state === RecipientStepState.FAILED || previous.state === RecipientStepState.SKIPPED) {
          await prisma.batchRecipientStep.updateMany({
            where: { recipientId: recipient.id, stepNumber: { gte: step.stepNumber }, state: RecipientStepState.PENDING },
            data: { state: RecipientStepState.SKIPPED, stopReason: 'PREVIOUS_STEP_FAILED' },
          })
          await settleBatchCompletion(batch.id)
        }
        break
      }
      if (!step.dueAt || step.dueAt.getTime() > at.getTime()) break

      const content = stepContent.get(step.stepNumber)
      if (!content) break

      const key = sequenceIdempotencyKey(
        batch.id,
        recipient.id,
        step.stepNumber,
        batch.approvalVersion,
      )
      due.push({
        workspaceId: batch.workspaceId,
        brandId: batch.brandId,
        ownerId: batch.ownerId,
        leadId: recipient.leadId,
        senderAccountId: batch.senderAccountId,
        batchId: batch.id,
        batchStepNumber: step.stepNumber,
        approvalVersion: batch.approvalVersion,
        source:
          step.stepNumber === 1 ? EmailSource.SEQUENCE_INITIAL : EmailSource.SEQUENCE_FOLLOWUP,
        subject: content.subject,
        body: content.body,
        runAfter: nextWindow(step.dueAt, sendWindow),
        idempotencyKey: key,
      })
      dueRecipientIds.push(recipient.id)
      break // one step per recipient per pass
    }
  }

  if (due.length === 0) return 0

  // Edit/re-approve in-flight duplicate guard: a step still PENDING may
  // already have been sent under an earlier approval version (dispatched
  // before the edit, completion not yet recorded). The new version's
  // idempotency key differs, so key dedupe alone would send it again. Any
  // ACCEPTED/UNCERTAIN log for this batch+lead+step — any approval version —
  // settles the step instead of queueing it.
  const priorLogs = await prisma.emailLog.findMany({
    where: {
      batchId: batch.id,
      leadId: { in: [...new Set(due.map((item) => item.leadId))] },
      batchStepNumber: { in: [...new Set(due.map((item) => item.batchStepNumber as number))] },
      outcome: { in: [SendOutcome.ACCEPTED, SendOutcome.UNCERTAIN] },
    },
    select: { id: true, leadId: true, batchStepNumber: true, outcome: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  })
  if (priorLogs.length > 0) {
    const priorByStep = new Map<string, (typeof priorLogs)[number]>()
    for (const log of priorLogs) {
      const key = `${log.leadId}:${log.batchStepNumber}`
      const existing = priorByStep.get(key)
      // An accepted send is conclusive; it wins over an uncertain attempt.
      if (!existing || (existing.outcome !== SendOutcome.ACCEPTED && log.outcome === SendOutcome.ACCEPTED)) {
        priorByStep.set(key, log)
      }
    }
    const remaining: Prisma.SendWorkItemCreateManyInput[] = []
    for (let i = 0; i < due.length; i++) {
      const item = due[i] as Prisma.SendWorkItemCreateManyInput
      const recipientId = dueRecipientIds[i] as string
      const prior = priorByStep.get(`${item.leadId}:${item.batchStepNumber}`)
      if (!prior) {
        remaining.push(item)
        continue
      }
      // Nothing queued for this step may go out either.
      await prisma.sendWorkItem.updateMany({
        where: {
          batchId: batch.id,
          leadId: item.leadId,
          batchStepNumber: item.batchStepNumber,
          state: { in: [WorkItemState.PENDING, WorkItemState.CLAIMED] },
        },
        data: {
          state: WorkItemState.CANCELLED,
          lastError: 'Step already sent under an earlier approval',
          claimedBy: null,
          leaseExpiresAt: null,
        },
      })
      if (prior.outcome === SendOutcome.ACCEPTED) {
        // Conditional PENDING → SENT, schedules the next step, settles.
        await recordStepSent({
          recipientId,
          stepNumber: item.batchStepNumber as number,
          emailLogId: prior.id,
          acceptedAt: prior.createdAt,
        })
      } else {
        const claimed = await prisma.batchRecipientStep.updateMany({
          where: {
            recipientId,
            stepNumber: item.batchStepNumber as number,
            state: RecipientStepState.PENDING,
          },
          data: {
            state: RecipientStepState.FAILED,
            stopReason: 'UNCERTAIN: send outcome unknown under an earlier approval; not resent',
          },
        })
        if (claimed.count > 0) {
          await prisma.batchRecipientStep.updateMany({
            where: {
              recipientId,
              stepNumber: { gt: item.batchStepNumber as number },
              state: RecipientStepState.PENDING,
            },
            data: { state: RecipientStepState.SKIPPED, stopReason: 'PREVIOUS_STEP_FAILED' },
          })
        }
        await settleBatchCompletion(batch.id)
      }
    }
    due = remaining
    if (due.length === 0) return 0
  }

  // Preserve the worker's runAfter. Local headroom cannot override a Gmail
  // daily limit or the staggered wake times at the start of a new day.
  // Reactivate work cancelled while its step stayed PENDING and due — a
  // pause cancels PENDING/CLAIMED items, and an uncertain-not-sent requeue
  // does the same; without this, resume could never re-queue because the deterministic
  // idempotency key already exists and createMany would skip it forever.
  // Only rows in this due list (still PENDING/due, approval still matching —
  // the key encodes the approval version) are touched. `attempts` increments
  // so the dispatch attempt-scoped key is fresh and cannot replay a send the
  // provider may already have accepted under the old attempt number.
  // Grouped by the fields that differ per item so this stays a few statements.
  // Attempts only advance when the previous attempt actually reached
  // dispatch (an EmailLog exists for its attempt key). Pause/resume cycles
  // that cancelled work before any send must not burn the retry budget;
  // when a log does exist, the fresh attempt key prevents replaying it.
  const cancelledItems = await prisma.sendWorkItem.findMany({
    where: {
      idempotencyKey: { in: due.map((item) => item.idempotencyKey) },
      state: WorkItemState.CANCELLED,
    },
    select: { idempotencyKey: true, attempts: true, emailLogId: true },
  })
  const attemptKeys = cancelledItems.map(workerAttemptKey)
  const attemptedLogs = attemptKeys.length
    ? await prisma.emailLog.findMany({
        where: { idempotencyKey: { in: attemptKeys } },
        select: { idempotencyKey: true },
      })
    : []
  const attempted = new Set(
    attemptedLogs
      .map((log: { idempotencyKey: string | null }) => log.idempotencyKey)
      .filter((key: string | null): key is string => key !== null),
  )
  const incrementKeys = new Set(
    cancelledItems
      .filter((item) => attempted.has(workerAttemptKey(item)))
      .map((item: { idempotencyKey: string }) => item.idempotencyKey),
  )
  let reactivated = 0
  const groups = new Map<string, { keys: string[]; item: (typeof due)[number]; increment: boolean }>()
  for (const item of due) {
    const increment = incrementKeys.has(item.idempotencyKey)
    const groupKey = [item.runAfter instanceof Date ? item.runAfter.toISOString() : String(item.runAfter), item.senderAccountId, item.subject, item.body, increment].join('\u0000')
    const group = groups.get(groupKey)
    if (group) group.keys.push(item.idempotencyKey)
    else groups.set(groupKey, { keys: [item.idempotencyKey], item, increment })
  }
  for (const { keys, item, increment } of groups.values()) {
    const { count } = await prisma.sendWorkItem.updateMany({
      where: { idempotencyKey: { in: keys }, state: WorkItemState.CANCELLED },
      data: {
        state: WorkItemState.PENDING,
        // Do not bypass a future quota wake or retry delay on resume.
        senderAccountId: item.senderAccountId,
        subject: item.subject,
        body: item.body,
        claimedBy: null,
        claimedAt: null,
        leaseExpiresAt: null,
        ...(increment ? { attempts: { increment: 1 } } : {}),
      },
    })
    reactivated += count
  }

  // One insert for the whole pass. `skipDuplicates` turns a clash on the unique
  // idempotency key into "already queued" — the same protection the per-item
  // create relied on, without a round trip per recipient.
  try {
    const { count } = await prisma.sendWorkItem.createMany({ data: due, skipDuplicates: true })
    return reactivated + count
  } catch (error) {
    // Anything other than a duplicate. Fall back to the original per-item
    // behaviour, so one bad row cannot stop the rest of the batch being queued.
    captureServerError(error, { area: 'batches:enqueueDueWork', workspaceId: batch.workspaceId })
    let queued = 0
    for (const data of due) {
      try {
        await prisma.sendWorkItem.create({ data })
        queued += 1
      } catch {
        // Unique violation: this step is already queued. Expected under
        // concurrent pollers, and precisely the protection we want.
      }
    }
    return reactivated + queued
  }
}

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
