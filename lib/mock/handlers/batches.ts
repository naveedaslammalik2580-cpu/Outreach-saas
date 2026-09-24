import { mockAddressSuppressed } from '../brandScope'
import { mockBrandAccess, mockBrandRecordVisible, mockMemberBrandAccess } from '../brandScope'
/**
 * Automation batch routes: create from an import, review, approve, schedule,
 * pause, resume, cancel, change sender, and run a simulated send.
 *
 * The simulated send is what demonstrates the daily sender threshold. It never
 * contacts a provider and never starts a timer — it advances state only when
 * the client explicitly asks it to.
 */
import type { AutomationBatch, BatchRecipient, StopReason } from '@/lib/workflow/types'
import {
  BATCH_STATE_META,
  PAUSABLE_BATCH_STATES,
  TERMINAL_BATCH_STATES,
} from '@/lib/workflow/types'
import { SENDER_DAILY_SUCCESS_THRESHOLD } from '@/lib/workflow/constants'
import { WORKSPACE_ID } from '../data'
import { senderCounterKey, workspaceDay } from '../workflowData'
import { getCurrentUser, getDb, isAdmin, nextId, nowIso } from '../store'
import { notify, notifyOwnerAndAdmins } from './notify'
import {
  MAX_SEQUENCE_STEPS,
  dueAfter,
  initialRecipientSteps,
  isRecipientComplete,
  needsReapproval,
  nextDueStep,
  reconcileRecipientSteps,
  sequenceSnapshot,
  stopRemainingSteps,
} from '@/lib/workflow/sequence'
import { now } from '@/lib/workflow/clock'
import {
  asRecord,
  fail,
  findOwned,
  forbidden,
  intParam,
  type MockResult,
  notFound,
  num,
  ok,
  paginate,
  resolveTargetUser,
  str,
  unauthorized,
  visibleTo,
  wantsServerError,
} from './shared'

/** States in which the review wizard may still edit the batch. */
const EDITABLE_STATES = new Set(['DRAFT', 'READY_FOR_REVIEW'])

function batchById(id: string) {
  return findOwned(
    getDb().batches,
    id,
    (b) => b.id,
    (b) => b.ownerId,
  )
}

/** The workspace's own calendar day, so the reset happens at local midnight. */
function currentWorkspaceDay(): string {
  return workspaceDay(undefined, getDb().workspace.timezone)
}

/** Successful sends recorded for this user + sender on the workspace day. */
export function successCount(userId: string, senderAccountId: string): number {
  const key = senderCounterKey(WORKSPACE_ID, userId, senderAccountId, currentWorkspaceDay())
  return getDb().senderCounters.find((c) => c.key === key)?.successCount ?? 0
}

/**
 * Records one provider-accepted send against the shared daily counter.
 *
 * Exported so manual one-off sends consume the same allowance as automated
 * steps — there is exactly one counter per workspace + user + sender + day.
 */
export function incrementSenderSuccess(userId: string, senderAccountId: string): number {
  return incrementSuccess(userId, senderAccountId)
}

function incrementSuccess(userId: string, senderAccountId: string): number {
  const db = getDb()
  const day = currentWorkspaceDay()
  const key = senderCounterKey(WORKSPACE_ID, userId, senderAccountId, day)
  let counter = db.senderCounters.find((c) => c.key === key)
  if (!counter) {
    counter = {
      key,
      workspaceId: WORKSPACE_ID,
      userId,
      senderAccountId,
      day,
      successCount: 0,
    }
    db.senderCounters.push(counter)
  }
  counter.successCount += 1
  return counter.successCount
}

/** Senders a given user is permitted to send through: every sender on their brands. */
export function sendersFor(userId: string) {
  return getDb().senderAccounts.filter((s) => mockMemberBrandAccess(userId, s.brandId) && mockBrandRecordVisible(s))
}

/**
 * Why this batch cannot be approved, or null when it is ready.
 * Shared by the approve route and the review UI's readiness display.
 */
export function approvalBlocker(batch: AutomationBatch): string | null {
  const db = getDb()
  if (!mockBrandAccess(batch.brandId, true)) return 'Brand is unavailable or archived.'
  if (!batch.subject.trim() || !batch.body.trim()) {
    return 'Add a subject and body before approving.'
  }
  if (!batch.scheduledAt) return 'Choose a sending date and time before approving.'

  const owner = db.users.find((u) => u.id === batch.ownerId)
  const senderId = batch.senderAccountId ?? owner?.defaultSenderAccountId ?? null
  if (!senderId) {
    return 'No default sender account is assigned to this user. An admin must assign one in Settings before this batch can be approved.'
  }
  const sender = db.senderAccounts.find((s) => s.id === senderId)
  if (!sender) {
    return 'The assigned sender account no longer exists. An admin must assign a new one in Settings.'
  }
  if (sender.brandId !== batch.brandId) return 'Sender belongs to another brand.'
  if (!mockMemberBrandAccess(batch.ownerId, sender.brandId)) {
    return 'That sender belongs to a brand this user is not assigned to.'
  }
  if (!sender.isActive) {
    return `“${sender.name}” is inactive. An admin must activate it, or assign a different sender, before approval.`
  }
  if (batch.totalRecipients === 0) return 'This batch has no recipients.'
  return null
}

/** Stop condition for one recipient, evaluated at simulated send time. */
function stopReasonFor(recipient: BatchRecipient): StopReason | null {
  const db = getDb()
  const lead = db.leads.find((l) => l.id === recipient.leadId)
  if (!lead) return 'LEAD_INVALID'
  if (lead.unsubscribed) return 'LEAD_UNSUBSCRIBED'
  if (mockAddressSuppressed(lead.workspaceId, lead.email)) return 'LEAD_SUPPRESSED'
  if (lead.repliedAt) return 'LEAD_REPLIED'
  if (!lead.email) return 'LEAD_INVALID'

  // No batch-level duplicate check: with a multi-step sequence, an earlier
  // email for this batch is expected. Idempotency is guaranteed per step by
  // RecipientStep.state, which only ever moves out of PENDING once.

  const bounced = db.emails.some((e) => e.leadId === lead.id && e.status === 'BOUNCED')
  if (bounced) return 'LEAD_BOUNCED'

  return null
}

function serialize(batch: AutomationBatch) {
  const db = getDb()
  const owner = db.users.find((u) => u.id === batch.ownerId)
  const sender = db.senderAccounts.find((s) => s.id === batch.senderAccountId)
  return {
    ...batch,
    ownerName: owner?.name ?? 'Unknown',
    senderName: sender?.name ?? null,
    senderEmail: sender?.email ?? null,
    senderActive: sender?.isActive ?? false,
    stateLabel: BATCH_STATE_META[batch.state].label,
    stateDescription: BATCH_STATE_META[batch.state].description,
    approvalBlocker: approvalBlocker(batch),
    needsReapproval: needsReapproval(batch),
    stepCount: batch.steps.length,
    dueStepCount: getDb().batchRecipients
      .filter((r) => r.batchId === batch.id)
      .flatMap((r) => r.steps)
      .filter((s) => s.state === 'PENDING' && s.dueAt && new Date(s.dueAt).getTime() <= now().getTime()).length,
    dailySuccessCount: batch.senderAccountId
      ? successCount(batch.ownerId, batch.senderAccountId)
      : 0,
    dailyThreshold: SENDER_DAILY_SUCCESS_THRESHOLD,
  }
}

/** Keeps every recipient's progress rows in step with the batch's sequence. */
function syncRecipientSteps(batch: AutomationBatch): void {
  for (const recipient of getDb().batchRecipients.filter((r) => r.batchId === batch.id)) {
    recipient.steps = reconcileRecipientSteps(recipient, batch.steps)
  }
}

function recount(batch: AutomationBatch): void {
  const rows = getDb().batchRecipients.filter((r) => r.batchId === batch.id)
  batch.totalRecipients = rows.length
  batch.sentCount = rows.filter((r) => r.state === 'SENT').length
  batch.skippedCount = rows.filter((r) => r.state === 'SKIPPED').length
  batch.failedCount = rows.filter((r) => r.state === 'FAILED').length
  batch.updatedAt = nowIso()
}

export function handleBatches(
  method: string,
  path: string,
  params: URLSearchParams,
  body: unknown,
): MockResult | null {
  const db = getDb()
  const rec = asRecord(body)
  const me = getCurrentUser()
  if (!me) return unauthorized()

  // ── collection ───────────────────────────────────────────────────────────
  if (path === '/api/batches' && method === 'GET') {
    let rows = visibleTo(db.batches, (b) => b.ownerId)
    const userId = params.get('userId')
    if (userId) {
      // Members may only ever filter to themselves.
      if (!isAdmin() && userId !== me.id) return forbidden()
      rows = rows.filter((b) => b.ownerId === userId)
    }
    const state = params.get('state')
    if (state) rows = rows.filter((b) => b.state === state)
    const sorted = [...rows].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    return ok(
      paginate(sorted.map(serialize), intParam(params, 'page', 1), intParam(params, 'limit', 20)),
    )
  }

  if (path === '/api/batches' && method === 'POST') {
    if (wantsServerError(rec)) return fail('Internal server error', 500)
    const name = str(rec, 'name')
    if (!name || !name.trim()) return fail('name is required', 400)

    const target = resolveTargetUser(str(rec, 'ownerId'), db.users.map((u) => u.id))
    if ('error' in target) return target.error

    const leadIds = Array.isArray(rec['leadIds']) ? (rec['leadIds'] as unknown[]) : []
    const leads = db.leads.filter(
      (l) => leadIds.includes(l.id) && l.ownerId === target.userId && l.brandId === str(rec, 'brandId'),
    )
    if (leads.length === 0) {
      return fail('Select at least one lead belonging to the target user.', 400)
    }

    const owner = db.users.find((u) => u.id === target.userId)
    const batch: AutomationBatch = {
      brandId: str(rec, 'brandId'),
      id: nextId('bat'),
      name: name.trim(),
      state: 'READY_FOR_REVIEW',
      workspaceId: WORKSPACE_ID,
      ownerId: target.userId,
      createdById: me.id,
      templateId: null,
      subject: '',
      body: '',
      // Every batch starts as a single initial email; follow-ups are added in
      // the review wizard.
      steps: [
        { id: nextId('bst'), stepNumber: 1, delayDays: 0, templateId: null, subject: '', body: '' },
      ],
      approvedSnapshot: null,
      senderAccountId: owner?.defaultSenderAccountId ?? null,
      scheduledAt: null,
      approvedAt: null,
      approvedById: null,
      pausedReason: null,
      totalRecipients: leads.length,
      sentCount: 0,
      skippedCount: 0,
      failedCount: 0,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    }
    db.batches.unshift(batch)

    for (const lead of leads) {
      db.batchRecipients.push({
        brandId: batch.brandId,
        id: nextId('brc'),
        batchId: batch.id,
        leadId: lead.id,
        leadName: `${lead.firstName} ${lead.lastName}`.trim(),
        leadEmail: lead.email,
        leadCompany: lead.company,
        state: 'PENDING',
        stopReason: null,
        emailLogId: null,
        sentAt: null,
        steps: initialRecipientSteps(batch.steps),
      })
    }

    notifyOwnerAndAdmins({
      brandId: batch.brandId,
      userId: batch.ownerId,
      type: 'BATCH_READY_FOR_REVIEW',
      title: 'Batch ready for review',
      message: `“${batch.name}” has ${leads.length} lead${leads.length === 1 ? '' : 's'} waiting for review and approval.`,
      href: `/batches/${batch.id}`,
      dedupeKey: `ready:${batch.id}`,
    })

    return ok(serialize(batch), 201)
  }

  // ── single batch ─────────────────────────────────────────────────────────
  const detail = /^\/api\/batches\/([^/]+)$/.exec(path)
  if (detail) {
    const found = batchById(detail[1] as string)
    if ('error' in found) return found.error
    const batch = found.record

    if (method === 'GET') return ok(serialize(batch))

    if (method === 'PATCH') {
      if (wantsServerError(rec)) return fail('Internal server error', 500)
      if (!EDITABLE_STATES.has(batch.state)) {
        return fail(
          `This batch is ${BATCH_STATE_META[batch.state].label.toLowerCase()} and can no longer be edited.`,
          409,
        )
      }
      const name = str(rec, 'name')
      if (name !== undefined) {
        if (!name.trim()) return fail('name cannot be empty', 400)
        batch.name = name.trim()
      }
      // Subject/body live on the batch: editing them never touches the template.
      for (const field of ['subject', 'body'] as const) {
        const value = str(rec, field)
        if (value !== undefined) batch[field] = value
      }
      const templateId = str(rec, 'templateId')
      if (templateId !== undefined) {
        if (templateId && !db.templates.some((t) => t.id === templateId)) {
          return notFound('Template')
        }
        batch.templateId = templateId || null
      }
      const senderAccountId = str(rec, 'senderAccountId')
      if (senderAccountId !== undefined) {
        const sender = db.senderAccounts.find((s) => s.id === senderAccountId)
        if (!sender) return notFound('Sender account')
        if (sender.brandId !== batch.brandId) return fail('Sender belongs to another brand.', 404)
  if (!mockMemberBrandAccess(batch.ownerId, sender.brandId)) {
          return fail('That sender belongs to a brand this user is not assigned to.', 403)
        }
        batch.senderAccountId = senderAccountId
      }
      const scheduledAt = str(rec, 'scheduledAt')
      if (scheduledAt !== undefined) batch.scheduledAt = scheduledAt || null
      batch.updatedAt = nowIso()
      return ok(serialize(batch))
    }
  }

  const action = /^\/api\/batches\/([^/]+)\/([^/]+)$/.exec(path)
  if (!action) return null

  const found = batchById(action[1] as string)
  if ('error' in found) return found.error
  const batch = found.record
  const verb = action[2] as string

  // Adds more recipients to a batch that has not been approved yet.
  if (verb === 'leads' && method === 'POST') {
    // Never silently append to something already approved or running: the owner
    // approved a specific list, and new names were not part of that decision.
    if (batch.state !== 'DRAFT' && batch.state !== 'READY_FOR_REVIEW') {
      return fail(
        `“${batch.name}” is already ${BATCH_STATE_META[batch.state].label.toLowerCase()}. Create a new batch for these leads, or duplicate this one.`,
        409,
      )
    }

    const requested = Array.isArray(rec['leadIds']) ? (rec['leadIds'] as unknown[]) : []
    if (requested.length === 0) return fail('Select at least one lead.', 400)

    // Only the batch owner's own leads may be enrolled.
    const leads = db.leads.filter(
      (l) => requested.includes(l.id) && l.ownerId === batch.ownerId && l.brandId === batch.brandId,
    )
    if (leads.length === 0) {
      return fail('Select at least one lead belonging to this batch’s owner.', 400)
    }

    const alreadyHere = new Set(
      db.batchRecipients.filter((r) => r.batchId === batch.id).map((r) => r.leadId),
    )

    let added = 0
    const duplicates: string[] = []
    const overlapping: string[] = []

    for (const lead of leads) {
      if (alreadyHere.has(lead.id)) {
        duplicates.push(`${lead.firstName} ${lead.lastName}`.trim())
        continue
      }
      // Two live sequences for one lead would send twice; refuse the overlap.
      const clash = db.batches.find(
        (b) =>
          b.id !== batch.id &&
          (b.state === 'SCHEDULED' || b.state === 'SENDING' || b.state === 'APPROVED') &&
          db.batchRecipients.some(
            (r) => r.batchId === b.id && r.leadId === lead.id && !isRecipientComplete(r),
          ),
      )
      if (clash) {
        overlapping.push(`${lead.firstName} ${lead.lastName}`.trim())
        continue
      }

      db.batchRecipients.push({
        brandId: batch.brandId,
        id: nextId('brc'),
        batchId: batch.id,
        leadId: lead.id,
        leadName: `${lead.firstName} ${lead.lastName}`.trim(),
        leadEmail: lead.email,
        leadCompany: lead.company,
        state: 'PENDING',
        stopReason: null,
        emailLogId: null,
        sentAt: null,
        steps: initialRecipientSteps(batch.steps),
      })
      added += 1
    }

    recount(batch)
    return ok({ batch: serialize(batch), added, duplicates, overlapping })
  }

  // ── sequence steps ───────────────────────────────────────────────────────
  // Editable only while the batch has not started sending. Editing an approved
  // batch is allowed but invalidates approval (see needsReapproval).
  if (verb === 'steps') {
    const editable = !TERMINAL_BATCH_STATES.includes(batch.state) && batch.state !== 'SENDING'

    if (method === 'GET') return ok(batch.steps)

    if (!editable) {
      return fail('This batch can no longer have its sequence changed.', 409)
    }

    if (method === 'PUT') {
      // Whole-sequence replace: used by the wizard for edits and reordering.
      const incoming = Array.isArray(rec['steps']) ? (rec['steps'] as unknown[]) : []
      if (incoming.length === 0) return fail('A sequence needs at least one step.', 422)
      if (incoming.length > MAX_SEQUENCE_STEPS) {
        return fail(`A sequence may have at most ${MAX_SEQUENCE_STEPS} steps.`, 422)
      }

      const rebuilt = incoming.map((raw, index) => {
        const row = asRecord(raw)
        const delay = num(row, 'delayDays')
        return {
          id: str(row, 'id') ?? nextId('bst'),
          stepNumber: index + 1,
          // Step 1 always sends at the scheduled time.
          delayDays: index === 0 ? 0 : delay !== undefined && delay > 0 ? delay : 3,
          templateId: str(row, 'templateId') ?? null,
          subject: str(row, 'subject') ?? '',
          body: str(row, 'body') ?? '',
        }
      })

      const missing = rebuilt.find((x) => !x.subject.trim() || !x.body.trim())
      if (missing) {
        return fail(`Step ${missing.stepNumber} needs a subject and a body.`, 422)
      }

      batch.steps = rebuilt
      // Keep step 1 mirrored on the batch for list views and older callers.
      batch.subject = rebuilt[0]?.subject ?? ''
      batch.body = rebuilt[0]?.body ?? ''
      batch.templateId = rebuilt[0]?.templateId ?? null
      syncRecipientSteps(batch)
      batch.updatedAt = nowIso()
      return ok(serialize(batch))
    }
  }

  if (verb === 'recipients' && method === 'GET') {
    const rows = db.batchRecipients.filter((r) => r.batchId === batch.id)
    return ok(paginate(rows, intParam(params, 'page', 1), intParam(params, 'limit', 50)))
  }

  if (verb === 'approve' && method === 'POST') {
    // Idempotent: approving an unchanged, already-approved batch is a no-op, so
    // a double submit cannot re-stamp or re-notify. A batch edited since its
    // approval is the exception — that genuinely needs approving again.
    if (
      (batch.state === 'APPROVED' || batch.state === 'SCHEDULED') &&
      !needsReapproval(batch)
    ) {
      return ok(serialize(batch))
    }
    const reapproving = batch.state === 'APPROVED' || batch.state === 'SCHEDULED'
    if (!reapproving && batch.state !== 'READY_FOR_REVIEW' && batch.state !== 'DRAFT') {
      return fail(
        `A ${BATCH_STATE_META[batch.state].label.toLowerCase()} batch cannot be approved.`,
        409,
      )
    }
    // Fall back to the owner's default sender if the wizard did not set one.
    if (!batch.senderAccountId) {
      const owner = db.users.find((u) => u.id === batch.ownerId)
      batch.senderAccountId = owner?.defaultSenderAccountId ?? null
    }
    const blocker = approvalBlocker(batch)
    if (blocker) return fail(blocker, 422)

    batch.state = 'SCHEDULED'
    batch.approvedAt = nowIso()
    batch.approvedById = me.id
    batch.pausedReason = null
    // Freeze exactly what was approved, so a later edit is detectable.
    batch.approvedSnapshot = sequenceSnapshot(batch)
    batch.updatedAt = nowIso()

    // Step 1 becomes due at the scheduled time; later steps wait for it.
    for (const recipient of db.batchRecipients.filter((r) => r.batchId === batch.id)) {
      recipient.steps = reconcileRecipientSteps(recipient, batch.steps)
      const first = recipient.steps.find((s) => s.stepNumber === 1)
      if (first && first.state === 'PENDING') first.dueAt = batch.scheduledAt
    }

    notifyOwnerAndAdmins({
      brandId: batch.brandId,
      userId: batch.ownerId,
      type: 'BATCH_APPROVED',
      title: 'Batch approved and scheduled',
      message: `“${batch.name}” was approved and is scheduled for ${new Date(batch.scheduledAt as string).toLocaleString()}.`,
      href: `/batches/${batch.id}`,
      dedupeKey: `approved:${batch.id}`,
    })
    return ok(serialize(batch))
  }

  if (verb === 'pause' && method === 'POST') {
    if (!PAUSABLE_BATCH_STATES.includes(batch.state)) {
      return fail('This batch cannot be paused from its current state.', 409)
    }
    batch.state = 'PAUSED_BY_USER'
    batch.pausedReason = 'BATCH_PAUSED_BY_USER'
    batch.updatedAt = nowIso()
    return ok(serialize(batch))
  }

  if (verb === 'resume' && method === 'POST') {
    if (batch.state === 'PAUSED_SENDER_CHANGE_REQUIRED') {
      // Resuming is only allowed once the threshold no longer applies —
      // either a different sender was chosen, or the day rolled over.
      const senderId = batch.senderAccountId
      if (!senderId) return fail('Choose a sender account before resuming.', 422)
      if (successCount(batch.ownerId, senderId) >= SENDER_DAILY_SUCCESS_THRESHOLD) {
        return fail(
          `“${db.senderAccounts.find((s) => s.id === senderId)?.name ?? 'This sender'}” has already reached ${SENDER_DAILY_SUCCESS_THRESHOLD} successful sends today. Select another sender assigned to you, or wait for the daily reset.`,
          422,
        )
      }
    } else if (batch.state !== 'PAUSED_BY_USER') {
      return fail('This batch is not paused.', 409)
    }
    const blocker = approvalBlocker(batch)
    if (blocker) return fail(blocker, 422)
    batch.state = 'SCHEDULED'
    batch.pausedReason = null
    batch.updatedAt = nowIso()
    return ok(serialize(batch))
  }

  if (verb === 'cancel' && method === 'POST') {
    if (TERMINAL_BATCH_STATES.includes(batch.state)) {
      return fail('This batch has already finished.', 409)
    }
    batch.state = 'CANCELLED'
    batch.pausedReason = null
    batch.updatedAt = nowIso()
    return ok(serialize(batch))
  }

  if (verb === 'sender' && method === 'POST') {
    const senderAccountId = str(rec, 'senderAccountId')
    if (!senderAccountId) return fail('senderAccountId is required', 400)
    const sender = db.senderAccounts.find((s) => s.id === senderAccountId)
    if (!sender) return notFound('Sender account')
    // Any sender on a brand the batch owner is assigned to may be used.
    if (sender.brandId !== batch.brandId) return fail('Sender belongs to another brand.', 404)
  if (!mockMemberBrandAccess(batch.ownerId, sender.brandId)) {
      return fail('That sender belongs to a brand this user is not assigned to.', 403)
    }
    if (!sender.isActive) {
      return fail(`“${sender.name}” is inactive. Ask an admin to activate it.`, 422)
    }
    if (successCount(batch.ownerId, sender.id) >= SENDER_DAILY_SUCCESS_THRESHOLD) {
      return fail(
        `“${sender.name}” has already reached ${SENDER_DAILY_SUCCESS_THRESHOLD} successful sends today. Choose another sender, or wait for the daily reset.`,
        422,
      )
    }

    const previous = db.senderAccounts.find((s) => s.id === batch.senderAccountId)
    batch.senderAccountId = sender.id
    // Historical email attribution is deliberately left untouched.
    if (batch.state === 'PAUSED_SENDER_CHANGE_REQUIRED') {
      batch.state = 'SCHEDULED'
      batch.pausedReason = null
    }
    batch.updatedAt = nowIso()

    notify({
      brandId: batch.brandId,
      userId: batch.ownerId,
      type: 'SENDER_CHANGED',
      title: 'Sender changed',
      message: `“${batch.name}” will now send from ${sender.name}${previous ? ` instead of ${previous.name}` : ''}.`,
      href: `/batches/${batch.id}`,
      dedupeKey: `sender-changed:${batch.id}:${sender.id}:${nowIso()}`,
    })
    return ok(serialize(batch))
  }

  // Advances simulated sending. Nothing is transmitted; this only mutates the
  // in-memory store, and only ever one step per recipient per call.
  if ((verb === 'simulate-send' || verb === 'send-due') && method === 'POST') {
    if (batch.state !== 'SCHEDULED' && batch.state !== 'SENDING') {
      return fail(
        `“${BATCH_STATE_META[batch.state].label}” batches do not send. ${BATCH_STATE_META[batch.state].description}`,
        409,
      )
    }
    // An edit after approval invalidates it: nothing further may go out until
    // the owner approves the changed sequence.
    if (needsReapproval(batch)) {
      return fail(
        'This sequence changed after it was approved. Review and approve it again before sending continues.',
        409,
      )
    }
    if (batch.scheduledAt && new Date(batch.scheduledAt).getTime() > now().getTime()) {
      return fail('The scheduled send time has not arrived yet.', 409)
    }
    const senderId = batch.senderAccountId
    if (!senderId) return fail('No sender account is assigned to this batch.', 422)
    const sender = db.senderAccounts.find((s) => s.id === senderId)
    if (!sender) return fail('The assigned sender account no longer exists.', 422)
    if (!sender.isActive) return fail(`“${sender.name}” is inactive.`, 422)

    batch.state = 'SENDING'
    const at = now()
    const recipients = db.batchRecipients.filter((r) => r.batchId === batch.id)

    let sentNow = 0
    let paused = false

    for (const recipient of recipients) {
      recipient.steps = reconcileRecipientSteps(recipient, batch.steps)
      if (isRecipientComplete(recipient)) continue

      if (successCount(batch.ownerId, senderId) >= SENDER_DAILY_SUCCESS_THRESHOLD) {
        paused = true
        break
      }

      // A lead-level stop ends the whole remaining sequence, not just one step.
      const stop = stopReasonFor(recipient)
      if (stop) {
        stopRemainingSteps(recipient, stop)
        continue
      }

      const { step, reason } = nextDueStep(recipient, at)
      if (!step) {
        // Not an error — the recipient is simply waiting.
        if (reason && recipient.state === 'PENDING') recipient.stopReason = reason
        continue
      }

      const lead = db.leads.find((l) => l.id === recipient.leadId)
      if (!lead) {
        stopRemainingSteps(recipient, 'LEAD_DELETED')
        continue
      }

      const content = batch.steps.find((x) => x.stepNumber === step.stepNumber)
      if (!content) continue

      const emailId = nextId('eml')
      db.emails.unshift({
        brandId: lead.brandId,
        id: emailId,
        to: lead.email,
        subject: content.subject,
        body: content.body,
        status: 'SENT',
        leadId: lead.id,
        batchId: batch.id,
        batchStepNumber: step.stepNumber,
        senderAccountId: senderId,
        sentById: batch.ownerId,
        ownerId: batch.ownerId,
        providerMessageId: `mock-${emailId}@example.invalid`,
        sentBy: { name: db.users.find((u) => u.id === batch.ownerId)?.name ?? 'Unknown' },
        createdAt: nowIso(),
      })

      step.state = 'SENT'
      step.stopReason = null
      step.emailLogId = emailId
      step.sentAt = nowIso()

      // The next step's clock starts from this accepted send, not from import.
      const following = recipient.steps.find((x) => x.stepNumber === step.stepNumber + 1)
      const followingContent = batch.steps.find((x) => x.stepNumber === step.stepNumber + 1)
      if (following && followingContent) {
        following.dueAt = dueAfter(at, followingContent.delayDays)
      }

      // Mirror the latest send onto the recipient row for list views.
      recipient.emailLogId = emailId
      recipient.sentAt = step.sentAt
      recipient.stopReason = null
      recipient.state = isRecipientComplete(recipient) ? 'SENT' : 'PENDING'
      if (isRecipientComplete(recipient)) recipient.state = 'SENT'

      if (lead.stage === 'NEW') lead.stage = 'CONTACTED'
      lead.emailStatus = 'SENT'
      lead.activeBatchId = batch.id

      // Only sends the provider accepted increment the counter.
      const total = incrementSuccess(batch.ownerId, senderId)
      sentNow += 1

      if (total >= SENDER_DAILY_SUCCESS_THRESHOLD) {
        paused = true
        break
      }
    }

    recount(batch)
    const unfinished = db.batchRecipients.filter(
      (r) => r.batchId === batch.id && !isRecipientComplete(r),
    )

    if (paused && unfinished.length > 0) {
      batch.state = 'PAUSED_SENDER_CHANGE_REQUIRED'
      batch.pausedReason = 'SENDER_THRESHOLD_REACHED'
      for (const r of unfinished) r.stopReason = 'BATCH_PAUSED_SENDER_CHANGE'

      notify({
        brandId: batch.brandId,
        userId: batch.ownerId,
        type: 'SENDER_THRESHOLD_REACHED',
        title: 'Daily sender limit reached',
        message: `${sender.name} reached ${SENDER_DAILY_SUCCESS_THRESHOLD} successful sends today.`,
        href: '/resources?tab=senders',
        dedupeKey: `threshold:${senderId}:${currentWorkspaceDay()}`,
      })
      notifyOwnerAndAdmins({
        brandId: batch.brandId,
        userId: batch.ownerId,
        type: 'SENDER_CHANGE_REQUIRED',
        title: 'Sender change required',
        message: `“${batch.name}” paused after ${SENDER_DAILY_SUCCESS_THRESHOLD} successful sends from ${sender.name}. Choose another sender assigned to you, or wait for the daily reset.`,
        href: `/batches/${batch.id}`,
        dedupeKey: `sender-change:${batch.id}:${currentWorkspaceDay()}`,
      })
    } else if (unfinished.length === 0) {
      // Completion means every recipient's whole sequence is terminal, not
      // merely that the initial email went out.
      batch.state = 'COMPLETED'
      batch.pausedReason = null
      notifyOwnerAndAdmins({
        brandId: batch.brandId,
        userId: batch.ownerId,
        type: 'SEQUENCE_COMPLETED',
        title: 'Sequence completed',
        message: `“${batch.name}” finished every step: ${batch.sentCount} sent, ${batch.skippedCount} skipped.`,
        href: `/batches/${batch.id}`,
        dedupeKey: `completed:${batch.id}`,
      })
    }

    batch.updatedAt = nowIso()
    if (verb === 'send-due') {
      const pending = db.batchRecipients
        .filter((r) => r.batchId === batch.id)
        .flatMap((r) => r.steps)
        .filter((s) => s.state === 'PENDING')
      return ok({
        sent: sentNow,
        failed: 0,
        skipped: 0,
        uncertain: 0,
        remaining: pending.length,
        dueRemaining: pending.filter((s) => s.dueAt && new Date(s.dueAt).getTime() <= now().getTime()).length,
      })
    }
    return ok({ batch: serialize(batch), sentNow, paused, remaining: unfinished.length })
  }

  return null
}
