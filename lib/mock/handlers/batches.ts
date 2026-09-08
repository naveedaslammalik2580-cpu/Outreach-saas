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
  asRecord,
  fail,
  findOwned,
  forbidden,
  intParam,
  type MockResult,
  notFound,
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

/** Senders a given user is permitted to send through. */
export function sendersFor(userId: string) {
  return getDb().senderAccounts.filter((s) => s.ownerId === userId)
}

/**
 * Why this batch cannot be approved, or null when it is ready.
 * Shared by the approve route and the review UI's readiness display.
 */
export function approvalBlocker(batch: AutomationBatch): string | null {
  const db = getDb()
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
  if (sender.ownerId !== batch.ownerId) {
    return 'That sender account is assigned to another user. Choose a sender assigned to this user.'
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
  if (lead.repliedAt) return 'LEAD_REPLIED'
  if (!lead.email) return 'LEAD_INVALID'

  const previous = db.emails.find(
    (e) => e.leadId === lead.id && e.batchId === recipient.batchId,
  )
  if (previous) return 'DUPLICATE_STEP'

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
    dailySuccessCount: batch.senderAccountId
      ? successCount(batch.ownerId, batch.senderAccountId)
      : 0,
    dailyThreshold: SENDER_DAILY_SUCCESS_THRESHOLD,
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
      (l) => leadIds.includes(l.id) && l.ownerId === target.userId,
    )
    if (leads.length === 0) {
      return fail('Select at least one lead belonging to the target user.', 400)
    }

    const owner = db.users.find((u) => u.id === target.userId)
    const batch: AutomationBatch = {
      id: nextId('bat'),
      name: name.trim(),
      state: 'READY_FOR_REVIEW',
      workspaceId: WORKSPACE_ID,
      ownerId: target.userId,
      createdById: me.id,
      templateId: null,
      subject: '',
      body: '',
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
      })
    }

    notifyOwnerAndAdmins({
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
        if (sender.ownerId !== batch.ownerId) {
          return fail('That sender account is not assigned to this user.', 403)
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

  if (verb === 'recipients' && method === 'GET') {
    const rows = db.batchRecipients.filter((r) => r.batchId === batch.id)
    return ok(paginate(rows, intParam(params, 'page', 1), intParam(params, 'limit', 50)))
  }

  if (verb === 'approve' && method === 'POST') {
    // Idempotent: approving an already-approved batch is a no-op that returns
    // the same result, so a double submit cannot re-stamp or re-notify.
    if (batch.state === 'APPROVED' || batch.state === 'SCHEDULED') {
      return ok(serialize(batch))
    }
    if (batch.state !== 'READY_FOR_REVIEW' && batch.state !== 'DRAFT') {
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
    batch.updatedAt = nowIso()

    notifyOwnerAndAdmins({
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
    // A user may never send through somebody else's sender.
    if (sender.ownerId !== batch.ownerId) {
      return fail('That sender account is not assigned to this user.', 403)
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
      userId: batch.ownerId,
      type: 'SENDER_CHANGED',
      title: 'Sender changed',
      message: `“${batch.name}” will now send from ${sender.name}${previous ? ` instead of ${previous.name}` : ''}.`,
      href: `/batches/${batch.id}`,
      dedupeKey: `sender-changed:${batch.id}:${sender.id}:${nowIso()}`,
    })
    return ok(serialize(batch))
  }

  // Advances simulated sending one step at a time. Nothing is transmitted.
  if (verb === 'simulate-send' && method === 'POST') {
    if (batch.state !== 'SCHEDULED' && batch.state !== 'SENDING') {
      return fail(
        `“${BATCH_STATE_META[batch.state].label}” batches do not send. ${BATCH_STATE_META[batch.state].description}`,
        409,
      )
    }
    if (batch.scheduledAt && new Date(batch.scheduledAt).getTime() > Date.now()) {
      return fail('The scheduled send time has not arrived yet.', 409)
    }
    const senderId = batch.senderAccountId
    if (!senderId) return fail('No sender account is assigned to this batch.', 422)
    const sender = db.senderAccounts.find((s) => s.id === senderId)
    if (!sender) return fail('The assigned sender account no longer exists.', 422)
    if (!sender.isActive) return fail(`“${sender.name}” is inactive.`, 422)

    batch.state = 'SENDING'
    const pending = db.batchRecipients.filter(
      (r) => r.batchId === batch.id && r.state === 'PENDING',
    )

    let sentNow = 0
    let paused = false

    for (const recipient of pending) {
      if (successCount(batch.ownerId, senderId) >= SENDER_DAILY_SUCCESS_THRESHOLD) {
        paused = true
        break
      }

      const stop = stopReasonFor(recipient)
      if (stop) {
        recipient.state = 'SKIPPED'
        recipient.stopReason = stop
        continue
      }

      const lead = db.leads.find((l) => l.id === recipient.leadId)
      if (!lead) {
        recipient.state = 'FAILED'
        recipient.stopReason = 'LEAD_INVALID'
        continue
      }

      const emailId = nextId('eml')
      db.emails.unshift({
        id: emailId,
        to: lead.email,
        subject: batch.subject,
        body: batch.body,
        status: 'SENT',
        leadId: lead.id,
        batchId: batch.id,
        senderAccountId: senderId,
        sentById: batch.ownerId,
        ownerId: batch.ownerId,
        providerMessageId: `mock-${emailId}@example.invalid`,
        sentBy: { name: db.users.find((u) => u.id === batch.ownerId)?.name ?? 'Unknown' },
        createdAt: nowIso(),
      })

      recipient.state = 'SENT'
      recipient.stopReason = null
      recipient.emailLogId = emailId
      recipient.sentAt = nowIso()
      if (lead.stage === 'NEW') lead.stage = 'CONTACTED'
      lead.emailStatus = 'SENT'

      // Only sends the provider accepted increment the counter.
      const total = incrementSuccess(batch.ownerId, senderId)
      sentNow += 1

      if (total >= SENDER_DAILY_SUCCESS_THRESHOLD) {
        paused = true
        break
      }
    }

    recount(batch)
    const stillPending = db.batchRecipients.some(
      (r) => r.batchId === batch.id && r.state === 'PENDING',
    )

    if (paused && stillPending) {
      batch.state = 'PAUSED_SENDER_CHANGE_REQUIRED'
      batch.pausedReason = 'SENDER_THRESHOLD_REACHED'
      for (const r of db.batchRecipients.filter(
        (x) => x.batchId === batch.id && x.state === 'PENDING',
      )) {
        r.stopReason = 'BATCH_PAUSED_SENDER_CHANGE'
      }

      notify({
        userId: batch.ownerId,
        type: 'SENDER_THRESHOLD_REACHED',
        title: 'Daily sender limit reached',
        message: `${sender.name} reached ${SENDER_DAILY_SUCCESS_THRESHOLD} successful sends today.`,
        href: '/sender-accounts',
        dedupeKey: `threshold:${senderId}:${currentWorkspaceDay()}`,
      })
      notifyOwnerAndAdmins({
        userId: batch.ownerId,
        type: 'SENDER_CHANGE_REQUIRED',
        title: 'Sender change required',
        message: `“${batch.name}” paused after ${SENDER_DAILY_SUCCESS_THRESHOLD} successful sends from ${sender.name}. Choose another sender assigned to you, or wait for the daily reset.`,
        href: `/batches/${batch.id}`,
        dedupeKey: `sender-change:${batch.id}:${currentWorkspaceDay()}`,
      })
    } else if (!stillPending) {
      batch.state = 'COMPLETED'
      batch.pausedReason = null
      notifyOwnerAndAdmins({
        userId: batch.ownerId,
        type: 'BATCH_COMPLETED',
        title: 'Batch completed',
        message: `“${batch.name}” finished: ${batch.sentCount} sent, ${batch.skippedCount} skipped.`,
        href: `/batches/${batch.id}`,
        dedupeKey: `completed:${batch.id}`,
      })
    }

    batch.updatedAt = nowIso()
    return ok({ batch: serialize(batch), sentNow, paused })
  }

  return null
}
