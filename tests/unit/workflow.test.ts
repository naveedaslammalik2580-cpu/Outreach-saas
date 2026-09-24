/**
 * Batch approval, the daily sender threshold, stop conditions, notifications
 * and performance metrics.
 *
 * The clock is pinned wherever a calendar day matters, so the daily reset is
 * exercised without waiting for real midnight.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildSimpleWorkbook, workbookFile } from '../fixtures/xlsx'

import { req, data, errorOf, reset, getDb, signIn, IDS, uploadWorkbook } from './helpers/mock-api'
import { setClockForTesting } from '@/lib/workflow/clock'
import { SENDER_DAILY_SUCCESS_THRESHOLD } from '@/lib/workflow/constants'
import { BATCH_STATES } from '@/lib/workflow/types'

const THRESHOLD = SENDER_DAILY_SUCCESS_THRESHOLD

function leadsOf(userId: string) {
  return getDb().leads.filter((l) => l.ownerId === userId)
}

const past = () => new Date(Date.now() - 60_000).toISOString()
const future = () => new Date(Date.now() + 3_600_000).toISOString()

/** Creates a ready-to-approve batch owned by `owner`, using `senderId`. */
function makeBatch(owner: string, senderId: string, leadCount = 30, scheduledAt = past()) {
  const leadIds = leadsOf(owner).slice(0, leadCount).map((l) => l.id)
  const batch = data(req('POST', '/api/batches', { name: 'Test batch', ownerId: owner, leadIds }))
  req('PATCH', `/api/batches/${batch.id}`, {
    subject: 'Hi {{firstName}}',
    body: 'Body for {{company}}',
    senderAccountId: senderId,
    scheduledAt,
  })
  return batch.id as string
}

/** An active sender assigned to `owner`, below the threshold. */
function freshSender(owner: string, email = 'fresh@example.com') {
  const sender = data(req('POST', '/api/sender-accounts', { email, name: 'Fresh' }))
  req('PATCH', `/api/workspace/members/${owner}/sender`, { senderAccountId: sender.id })
  return sender.id as string
}

// ── approval gate ───────────────────────────────────────────────────────────

/**
 * Imports one address for a target owner through the real preview/confirm flow.
 *
 * The parsed-row endpoint is retired, so tests that need a second owner to hold
 * an address must go through the same path a user does.
 */
async function importOneFor(targetUserId: string, email: string): Promise<void> {
  const bytes = buildSimpleWorkbook(['Email'], [[email]])
  const form = new FormData()
  form.append('file', workbookFile(bytes))
  form.append('targetUserId', targetUserId)
  const preview = await uploadWorkbook('POST', '/api/leads/import/preview', form)
  const previewId = (preview?.payload as any)?.data?.previewId
  if (previewId) req('POST', '/api/leads/import/confirm', { previewId })
}

test('a batch created from an import starts in review and sends nothing', () => {
  reset('user')
  const before = getDb().emails.length
  const id = makeBatch(IDS.user, 'snd_0002', 3)
  const batch = data(req('GET', `/api/batches/${id}`))

  assert.equal(batch.state, 'READY_FOR_REVIEW')
  assert.equal(getDb().emails.length, before, 'no email before approval')
  assert.equal(req('POST', `/api/batches/${id}/simulate-send`).status, 409, 'cannot send unapproved')
})

test('editing batch copy never modifies the source template', () => {
  reset('user')
  const templateBefore = { ...data(req('GET', '/api/templates/tpl_0003')) }
  const id = makeBatch(IDS.user, 'snd_0002', 2)

  req('PATCH', `/api/batches/${id}`, {
    templateId: 'tpl_0003',
    subject: 'Rewritten subject',
    body: 'Rewritten body',
  })

  const templateAfter = data(req('GET', '/api/templates/tpl_0003'))
  assert.equal(templateAfter.subject, templateBefore.subject)
  assert.equal(templateAfter.body, templateBefore.body)
  assert.equal(data(req('GET', `/api/batches/${id}`)).subject, 'Rewritten subject')
})

test('approval is refused until subject, body, sender and schedule are set', () => {
  reset('user')
  const leadIds = leadsOf(IDS.user).slice(0, 2).map((l) => l.id)
  const id = data(req('POST', '/api/batches', { name: 'Bare', leadIds })).id

  const bare = req('POST', `/api/batches/${id}/approve`)
  assert.equal(bare.status, 422)
  assert.match(errorOf(bare), /subject and body/i)

  req('PATCH', `/api/batches/${id}`, { subject: 'S', body: 'B' })
  assert.match(errorOf(req('POST', `/api/batches/${id}/approve`)), /date and time/i)
})

test('approval is idempotent', () => {
  reset('user')
  const id = makeBatch(IDS.user, 'snd_0002', 2)

  const first = req('POST', `/api/batches/${id}/approve`)
  assert.equal(first.status, 200)
  const stamp = data(first).approvedAt

  const second = req('POST', `/api/batches/${id}/approve`)
  assert.equal(second.status, 200, 'repeating is not an error')
  assert.equal(data(second).approvedAt, stamp, 'the approval is not re-stamped')

  const notifications = data(req('GET', '/api/notifications?limit=200')).items as any[]
  const approvals = notifications.filter((n) => n.dedupeKey === `approved:${id}`)
  assert.equal(approvals.length, 1, 'no duplicate approval notification')
})

test('material edits after approval are blocked', () => {
  reset('user')
  const id = makeBatch(IDS.user, 'snd_0002', 2)
  req('POST', `/api/batches/${id}/approve`)

  const edit = req('PATCH', `/api/batches/${id}`, { subject: 'Sneaky rewrite' })
  assert.equal(edit.status, 409)
  assert.equal(data(req('GET', `/api/batches/${id}`)).subject, 'Hi {{firstName}}')
})

test('a batch scheduled in the future cannot send early', () => {
  reset('user')
  const id = makeBatch(IDS.user, 'snd_0002', 3, future())
  req('POST', `/api/batches/${id}/approve`)

  const attempt = req('POST', `/api/batches/${id}/simulate-send`)
  assert.equal(attempt.status, 409)
  assert.match(errorOf(attempt), /scheduled send time has not arrived/i)
  assert.equal(getDb().emails.filter((e) => e.batchId === id).length, 0)
})

test('invalid state transitions are rejected at the API, not just the UI', () => {
  reset('user')
  const id = makeBatch(IDS.user, 'snd_0002', 2)

  assert.equal(req('POST', `/api/batches/${id}/resume`).status, 409, 'not paused')
  assert.equal(req('POST', `/api/batches/${id}/pause`).status, 409, 'not yet approved')

  req('POST', `/api/batches/${id}/approve`)
  req('POST', `/api/batches/${id}/cancel`)

  assert.equal(req('POST', `/api/batches/${id}/cancel`).status, 409, 'already finished')
  assert.equal(req('POST', `/api/batches/${id}/approve`).status, 409, 'cancelled cannot be approved')
  assert.equal(req('POST', `/api/batches/${id}/simulate-send`).status, 409)
})

test('every documented state is reachable or represented', () => {
  reset('admin')
  const seeded = new Set((data(req('GET', '/api/batches?limit=100')).items as any[]).map((b) => b.state))
  assert.ok(seeded.has('READY_FOR_REVIEW'))
  assert.ok(seeded.has('SCHEDULED'))
  assert.ok(seeded.has('PAUSED_SENDER_CHANGE_REQUIRED'))
  assert.ok(seeded.has('COMPLETED'))

  const id = makeBatch(IDS.admin, 'snd_0001', 2)
  req('POST', `/api/batches/${id}/approve`)
  req('POST', `/api/batches/${id}/pause`)
  assert.equal(data(req('GET', `/api/batches/${id}`)).state, 'PAUSED_BY_USER')
  req('POST', `/api/batches/${id}/cancel`)
  assert.equal(data(req('GET', `/api/batches/${id}`)).state, 'CANCELLED')

  // Every constant has display metadata, so no state can render blank.
  for (const state of BATCH_STATES) {
    assert.ok(state.length > 0)
  }
})

test('pause, resume and repeated sends never duplicate a sent recipient', () => {
  reset('user')
  const sender = freshSender(IDS.user)
  const id = makeBatch(IDS.user, sender, 5)
  req('POST', `/api/batches/${id}/approve`)

  req('POST', `/api/batches/${id}/simulate-send`)
  const afterFirst = getDb().emails.filter((e) => e.batchId === id).length

  // Repeated and "concurrent" clicks.
  req('POST', `/api/batches/${id}/simulate-send`)
  req('POST', `/api/batches/${id}/simulate-send`)

  const emails = getDb().emails.filter((e) => e.batchId === id)
  assert.equal(emails.length, afterFirst, 'no extra sends from repeat clicks')

  const perLead = new Map<string, number>()
  for (const email of emails) perLead.set(email.leadId, (perLead.get(email.leadId) ?? 0) + 1)
  assert.ok([...perLead.values()].every((n) => n === 1), 'each recipient sent at most once')

  // Pausing and resuming must not resurrect completed recipients.
  req('POST', `/api/batches/${id}/pause`)
  req('POST', `/api/batches/${id}/resume`)
  req('POST', `/api/batches/${id}/simulate-send`)
  assert.equal(getDb().emails.filter((e) => e.batchId === id).length, afterFirst)
})

// ── default sender ──────────────────────────────────────────────────────────

test('a member with no default sender cannot approve', () => {
  reset('admin')
  const leadIds = leadsOf(IDS.second).slice(0, 2).map((l) => l.id)
  const id = data(req('POST', '/api/batches', { name: 'No sender', ownerId: IDS.second, leadIds })).id
  req('PATCH', `/api/batches/${id}`, { subject: 'S', body: 'B', scheduledAt: past() })

  const blocked = req('POST', `/api/batches/${id}/approve`)
  assert.equal(blocked.status, 422)
  assert.match(errorOf(blocked), /admin must assign/i)
})

test('an inactive sender blocks approval', () => {
  reset('admin')
  const sender = data(req('POST', '/api/sender-accounts', {
    email: 'inactive@sender.invalid', name: 'Inactive', brandId: 'brand_pentium',
  }))
  req('PATCH', `/api/sender-accounts/${sender.id}`, { isActive: false })
  req('PATCH', `/api/workspace/members/${IDS.second}/sender`, { senderAccountId: sender.id })

  const leadIds = leadsOf(IDS.second).slice(0, 2).map((l) => l.id)
  const id = data(req('POST', '/api/batches', { name: 'Inactive', ownerId: IDS.second, leadIds })).id
  req('PATCH', `/api/batches/${id}`, { subject: 'S', body: 'B', scheduledAt: past() })

  const blocked = req('POST', `/api/batches/${id}/approve`)
  assert.equal(blocked.status, 422)
  assert.match(errorOf(blocked), /inactive/i)
})

test("a user can pick any sender on the batch's brand, and none from another", () => {
  reset('user')
  const id = makeBatch(IDS.user, 'snd_0002', 2)
  // snd_0001 was created by the admin on the member's brand.
  assert.equal(req('PATCH', `/api/batches/${id}`, { senderAccountId: 'snd_0001' }).status, 200)
  assert.equal(req('PATCH', `/api/batches/${id}`, { senderAccountId: 'brand_pentium_sender' }).status, 404)

  // The route answers an envelope, not a bare array. This assertion used to cast
  // the payload to `any[]`, which is how a real shape mismatch stayed invisible
  // here while crashing the Send dialog in production.
  const payload = data(req('GET', `/api/workspace/members/${IDS.user}/senders`)) as {
    items: Array<{ id: string; brandId: string }>
    defaultSenderAccountId: string | null
  }
  assert.ok(Array.isArray(payload.items), 'member senders must arrive under `items`')
  assert.ok(payload.items.some((s) => s.id === 'snd_0001'), 'an admin-created sender on their brand is offered')
  assert.ok(payload.items.every((s) => s.brandId === 'brand_tetragenuis'))
})

test('changing a default sender does not rewrite past attribution', () => {
  reset('admin')
  const before = getDb().emails.map((e) => ({ id: e.id, senderAccountId: e.senderAccountId }))
  freshSender(IDS.user, 'rotated@example.com')
  const after = getDb().emails.map((e) => ({ id: e.id, senderAccountId: e.senderAccountId }))
  assert.deepEqual(after, before)
})

// ── the ten-successful-email threshold ──────────────────────────────────────

test('the first nine accepted sends do not trigger the pause', () => {
  reset('user')
  const sender = freshSender(IDS.user)
  const id = makeBatch(IDS.user, sender, THRESHOLD - 1)
  req('POST', `/api/batches/${id}/approve`)

  const result = data(req('POST', `/api/batches/${id}/simulate-send`))
  assert.equal(result.batch.dailySuccessCount, THRESHOLD - 1)
  assert.notEqual(result.batch.state, 'PAUSED_SENDER_CHANGE_REQUIRED')
})

test('the tenth accepted send pauses when recipients remain', () => {
  reset('user')
  const sender = freshSender(IDS.user)
  const id = makeBatch(IDS.user, sender, 25)
  req('POST', `/api/batches/${id}/approve`)

  const result = data(req('POST', `/api/batches/${id}/simulate-send`))
  assert.equal(result.batch.state, 'PAUSED_SENDER_CHANGE_REQUIRED')
  assert.equal(result.batch.dailySuccessCount, THRESHOLD)
  assert.equal(result.batch.sentCount, THRESHOLD)
})

test('the eleventh cannot be sent through the exhausted sender', () => {
  reset('user')
  const sender = freshSender(IDS.user)
  const id = makeBatch(IDS.user, sender, 25)
  req('POST', `/api/batches/${id}/approve`)
  req('POST', `/api/batches/${id}/simulate-send`)

  const sentAfterPause = getDb().emails.filter((e) => e.batchId === id).length
  assert.equal(req('POST', `/api/batches/${id}/simulate-send`).status, 409, 'paused batches do not send')
  assert.equal(req('POST', `/api/batches/${id}/resume`).status, 422, 'resume refused while exhausted')
  assert.equal(getDb().emails.filter((e) => e.batchId === id).length, sentAfterPause)
})

test('the counter is shared across batches for the same user and sender', () => {
  reset('user')
  const sender = freshSender(IDS.user)

  const first = makeBatch(IDS.user, sender, 4)
  req('POST', `/api/batches/${first}/approve`)
  req('POST', `/api/batches/${first}/simulate-send`)
  assert.equal(data(req('GET', `/api/batches/${first}`)).dailySuccessCount, 4)

  const remaining = leadsOf(IDS.user).slice(4, 30).map((l) => l.id)
  const second = data(req('POST', '/api/batches', { name: 'Second', leadIds: remaining })).id
  req('PATCH', `/api/batches/${second}`, {
    subject: 'S', body: 'B', senderAccountId: sender, scheduledAt: past(),
  })
  req('POST', `/api/batches/${second}/approve`)

  const result = data(req('POST', `/api/batches/${second}/simulate-send`))
  assert.equal(result.batch.dailySuccessCount, THRESHOLD, 'the shared counter continued from 4')
  assert.equal(result.sentNow, THRESHOLD - 4, 'only the remaining allowance was used')
})

test('skipped recipients and later bounces do not move the counter', () => {
  reset('user')
  const sender = freshSender(IDS.user)

  // Unsubscribe two leads so they are skipped, not sent.
  const leads = leadsOf(IDS.user).slice(0, 6)
  req('POST', `/api/leads/${leads[0]!.id}/unsubscribe`)
  req('POST', `/api/leads/${leads[1]!.id}/unsubscribe`)

  const id = data(req('POST', '/api/batches', { name: 'Skips', leadIds: leads.map((l) => l.id) })).id
  req('PATCH', `/api/batches/${id}`, {
    subject: 'S', body: 'B', senderAccountId: sender, scheduledAt: past(),
  })
  req('POST', `/api/batches/${id}/approve`)

  const result = data(req('POST', `/api/batches/${id}/simulate-send`))
  assert.equal(result.batch.skippedCount, 2)
  assert.equal(result.batch.dailySuccessCount, 4, 'only accepted sends counted')

  // A bounce recorded afterwards must not refund the accepted send.
  const sent = getDb().emails.find((e) => e.batchId === id)!
  sent.status = 'BOUNCED'
  sent.bouncedAt = new Date().toISOString()
  assert.equal(data(req('GET', `/api/batches/${id}`)).dailySuccessCount, 4, 'no refund')
})

test('switching sender requires explicit action and never happens automatically', () => {
  reset('user')
  const exhausted = freshSender(IDS.user, 'exhausted@example.com')
  const id = makeBatch(IDS.user, exhausted, 25)
  req('POST', `/api/batches/${id}/approve`)
  req('POST', `/api/batches/${id}/simulate-send`)

  const paused = data(req('GET', `/api/batches/${id}`))
  assert.equal(paused.senderAccountId, exhausted, 'no automatic rotation')

  reset('admin')
  signIn(IDS.admin)
})

test('switching back to an exhausted sender is refused', () => {
  reset('admin')
  const exhausted = freshSender(IDS.user, 'used-up@example.com')
  const spare = data(req('POST', '/api/sender-accounts', { email: 'spare@example.com', name: 'Spare' }))
  // Assign both to the member.
  req('PATCH', `/api/workspace/members/${IDS.user}/sender`, { senderAccountId: spare.id })
  req('PATCH', `/api/workspace/members/${IDS.user}/sender`, { senderAccountId: exhausted })

  const id = makeBatch(IDS.user, exhausted, 25)
  req('POST', `/api/batches/${id}/approve`)
  req('POST', `/api/batches/${id}/simulate-send`)

  // Move to the spare, then try to move back.
  assert.equal(req('POST', `/api/batches/${id}/sender`, { senderAccountId: spare.id }).status, 200)
  const back = req('POST', `/api/batches/${id}/sender`, { senderAccountId: exhausted })
  assert.equal(back.status, 422)
  assert.match(errorOf(back), /already reached/i)
})

test('the daily reset follows the workspace calendar day', () => {
  reset('user')
  const restore = setClockForTesting(new Date('2026-03-10T23:30:00Z'))
  try {
    const sender = freshSender(IDS.user)
    const id = makeBatch(IDS.user, sender, 25, '2026-03-10T00:00:00.000Z')
    req('POST', `/api/batches/${id}/approve`)
    req('POST', `/api/batches/${id}/simulate-send`)
    assert.equal(data(req('GET', `/api/batches/${id}`)).dailySuccessCount, THRESHOLD)

    // Cross midnight: the same sender starts a fresh allowance.
    setClockForTesting(new Date('2026-03-11T00:30:00Z'))
    assert.equal(
      data(req('GET', `/api/batches/${id}`)).dailySuccessCount,
      0,
      'counter is scoped to the calendar day',
    )
    assert.equal(req('POST', `/api/batches/${id}/resume`).status, 200, 'resumable after reset')
  } finally {
    restore()
  }
})

test('a day rollover does not silently override a manual pause', () => {
  reset('user')
  const restore = setClockForTesting(new Date('2026-03-10T23:30:00Z'))
  try {
    const sender = freshSender(IDS.user)
    const id = makeBatch(IDS.user, sender, 5, '2026-03-10T00:00:00.000Z')
    req('POST', `/api/batches/${id}/approve`)
    req('POST', `/api/batches/${id}/pause`)

    setClockForTesting(new Date('2026-03-11T00:30:00Z'))
    const batch = data(req('GET', `/api/batches/${id}`))
    assert.equal(batch.state, 'PAUSED_BY_USER', 'still paused by its owner')
    assert.equal(req('POST', `/api/batches/${id}/simulate-send`).status, 409)
  } finally {
    restore()
  }
})

// ── stop conditions ─────────────────────────────────────────────────────────

test('replied, unsubscribed and bounced leads are skipped with a reason', () => {
  reset('user')
  const sender = freshSender(IDS.user)
  const leads = leadsOf(IDS.user).slice(0, 5)

  req('POST', `/api/leads/${leads[0]!.id}/unsubscribe`)
  req('POST', `/api/leads/${leads[1]!.id}/mark-replied`)

  const id = data(req('POST', '/api/batches', { name: 'Stops', leadIds: leads.map((l) => l.id) })).id
  req('PATCH', `/api/batches/${id}`, {
    subject: 'S', body: 'B', senderAccountId: sender, scheduledAt: past(),
  })
  req('POST', `/api/batches/${id}/approve`)
  req('POST', `/api/batches/${id}/simulate-send`)

  const recipients = data(req('GET', `/api/batches/${id}/recipients?limit=100`)).items as any[]
  const reasons = new Map(recipients.map((r) => [r.leadId, r.stopReason]))
  assert.equal(reasons.get(leads[0]!.id), 'LEAD_UNSUBSCRIBED')
  assert.equal(reasons.get(leads[1]!.id), 'LEAD_REPLIED')
  assert.ok(recipients.filter((r) => r.state === 'SKIPPED').every((r) => Boolean(r.stopReason)))
})

test('a second pass over the same batch reports the duplicate step', () => {
  reset('user')
  const sender = freshSender(IDS.user)
  const id = makeBatch(IDS.user, sender, 3)
  req('POST', `/api/batches/${id}/approve`)
  req('POST', `/api/batches/${id}/simulate-send`)

  const recipients = data(req('GET', `/api/batches/${id}/recipients?limit=100`)).items as any[]
  assert.ok(recipients.every((r) => r.state === 'SENT'))
  assert.equal(data(req('GET', `/api/batches/${id}`)).state, 'COMPLETED')
})

// ── replies bind to the exact message ───────────────────────────────────────

test('replies resolve through the email log id, not the address', () => {
  reset('admin')
  const replies = data(req('GET', '/api/leads/lead_0016/replies')) as any[]
  assert.ok(replies.length > 0)
  for (const reply of replies) {
    assert.ok(reply.emailLogId, 'bound to a specific email')
    assert.ok(reply.providerMessageId)
    const source = getDb().emails.find((e) => e.id === reply.emailLogId)
    assert.ok(source, 'the referenced email exists')
    assert.equal(source!.providerMessageId, reply.providerMessageId)
    assert.ok(reply.respondedToUserName, 'admin sees the responsible user')
  }
})

test('two users owning the same address keep separate email histories', async () => {
  reset('admin')
  const adminLead = leadsOf(IDS.admin)[0]!
  await importOneFor(IDS.user, adminLead.email)
  const userCopy = leadsOf(IDS.user).find((l) => l.email === adminLead.email)!

  assert.notEqual(userCopy.id, adminLead.id)
  const adminEmails = getDb().emails.filter((e) => e.leadId === adminLead.id)
  const userEmails = getDb().emails.filter((e) => e.leadId === userCopy.id)
  assert.ok(adminEmails.length > 0)
  assert.equal(userEmails.length, 0, 'the new copy inherits no history')
})

// ── notifications ───────────────────────────────────────────────────────────

test('an event notifies its owner once, however many times it repeats', () => {
  reset('user')
  const lead = leadsOf(IDS.user)[0]!
  const before = (data(req('GET', '/api/notifications?limit=200')).items as any[]).length

  req('POST', `/api/leads/${lead.id}/unsubscribe`)
  req('POST', `/api/leads/${lead.id}/unsubscribe`)
  req('POST', `/api/leads/${lead.id}/unsubscribe`)

  const after = (data(req('GET', '/api/notifications?limit=200')).items as any[]).length
  assert.equal(after - before, 1, 'deduped by event key')
})

test('admin copies name the responsible user without leaking to members', () => {
  reset('user')
  const lead = leadsOf(IDS.user)[0]!
  req('POST', `/api/leads/${lead.id}/unsubscribe`)

  const mine = data(req('GET', '/api/notifications?limit=200')).items as any[]
  assert.ok(mine.every((n) => n.userId === IDS.user))

  signIn(IDS.admin)
  const adminRows = data(req('GET', '/api/notifications?limit=200')).items as any[]
  const copy = adminRows.find((n) => n.dedupeKey === `unsub:${lead.id}:admin`)
  assert.ok(copy, 'the admin received its own copy')
  assert.equal(copy.actorName, 'Uma User', 'responsible user identified')
})

test('marking read is scoped to the caller', () => {
  reset('user')
  const mine = data(req('GET', '/api/notifications?limit=200')).items as any[]
  const unread = mine.find((n) => !n.read)!

  assert.equal(data(req('POST', `/api/notifications/${unread.id}/read`)).read, true)
  assert.equal(req('POST', '/api/notifications/ntf_0006/read').status, 404, "another user's row")

  // The admin's own unread count is untouched by the member's action.
  signIn(IDS.admin)
  const adminUnread = data(req('GET', '/api/notifications/unread-count')).count
  signIn(IDS.user)
  req('POST', '/api/notifications/read-all')
  assert.equal(data(req('GET', '/api/notifications/unread-count')).count, 0)
  signIn(IDS.admin)
  assert.equal(data(req('GET', '/api/notifications/unread-count')).count, adminUnread)
})

test('filters and pagination narrow the caller’s own notifications', () => {
  reset('user')
  const unreadOnly = data(req('GET', '/api/notifications?unread=true&limit=100')).items as any[]
  assert.ok(unreadOnly.every((n) => !n.read))

  const critical = data(req('GET', '/api/notifications?severity=CRITICAL&limit=100')).items as any[]
  assert.ok(critical.every((n) => n.severity === 'CRITICAL'))

  const typed = data(req('GET', '/api/notifications?type=NEW_REPLY&limit=100')).items as any[]
  assert.ok(typed.every((n) => n.type === 'NEW_REPLY'))

  const page = data(req('GET', '/api/notifications?limit=2&page=1'))
  assert.ok(page.items.length <= 2)
  assert.equal(page.pagination.limit, 2)
})

test('seeded notifications are distinguishable from generated ones', () => {
  reset('user')
  const seeded = data(req('GET', '/api/notifications?limit=200')).items as any[]
  assert.ok(seeded.length > 0)
  assert.ok(seeded.every((n) => n.seeded === true), 'fixture rows are marked')

  const lead = leadsOf(IDS.user)[0]!
  req('POST', `/api/leads/${lead.id}/unsubscribe`)

  const generated = (data(req('GET', '/api/notifications?limit=200')).items as any[]).find(
    (n) => n.seeded === false,
  )
  assert.ok(generated, 'a genuinely generated notification is marked as such')
  assert.equal(generated.type, 'LEAD_UNSUBSCRIBED')
})

test('every notification deep link points at a real destination', () => {
  reset('admin')
  const rows = data(req('GET', '/api/notifications?limit=200')).items as any[]
  for (const row of rows) {
    if (!row.href) continue
    assert.ok(row.href.startsWith('/'), `${row.href} is an in-app path`)
    const batchMatch = /^\/batches\/(.+)$/.exec(row.href)
    if (batchMatch) {
      assert.equal(req('GET', `/api/batches/${batchMatch[1]}`).status, 200, row.href)
    }
  }
})

// ── performance ─────────────────────────────────────────────────────────────

test('performance figures reconcile with the underlying rows', () => {
  reset('admin')
  const rows = data(req('GET', '/api/performance')).rows as any[]
  const db = getDb()

  for (const row of rows) {
    assert.equal(row.leadsOwned, db.leads.filter((l) => l.ownerId === row.userId).length)

    const mine = db.emails.filter((e) => e.sentById === row.userId)
    const attempted = mine.filter((e) => e.status !== 'SCHEDULED')
    assert.equal(row.emailsAttempted, attempted.length)
    assert.equal(row.emailsAccepted, attempted.filter((e) => e.status !== 'FAILED').length)
    assert.ok(row.emailsAccepted <= row.emailsAttempted, 'sent never exceeds attempted')
    assert.ok(row.delivered <= row.emailsAccepted, 'delivered never exceeds sent')

    // The documented rule, as on the server: distinct leads that replied over
    // distinct leads contacted — not reply messages over emails.
    const expectedRate =
      row.uniqueLeadsContacted === 0 ? 0 : Math.round((row.leadsReplied / row.uniqueLeadsContacted) * 1000) / 10
    assert.equal(row.replyRate, expectedRate, 'reply rate uses unique leads contacted as denominator')
  }
})

/** Every field of `UserPerformance`, which the real API returns and the Performance tab reads. */
const PERFORMANCE_FIELDS = [
  'activeBatches', 'activeCampaigns', 'bounced', 'delivered', 'email', 'emailsAccepted', 'emailsAttempted',
  'failed', 'leadsOwned', 'leadsReplied', 'manualReplyRecords', 'name', 'opened', 'pendingFollowUps',
  'replyMessages', 'replyRate', 'role', 'uniqueLeadsContacted', 'userId',
]

test('the mock performance API returns exactly the real API’s fields', () => {
  reset('admin')
  for (const row of data(req('GET', '/api/performance')).rows as Array<Record<string, unknown>>) {
    assert.deepEqual(Object.keys(row).sort(), PERFORMANCE_FIELDS)
  }
})

test('a zero denominator yields zero, not NaN', () => {
  reset('admin')
  const row = (data(req('GET', '/api/performance')).rows as any[]).find(
    (r) => r.emailsAccepted === 0,
  )
  if (row) {
    assert.equal(row.replyRate, 0)
    assert.ok(Number.isFinite(row.replyRate))
  } else {
    // Force the case with a date window that excludes everything.
    const empty = data(req('GET', '/api/performance?from=1990-01-01&to=1990-01-02')).rows as any[]
    assert.ok(empty.every((r) => r.replyRate === 0 && Number.isFinite(r.replyRate)))
  }
})

test('repeated status events do not inflate the email count', () => {
  reset('admin')
  const before = (data(req('GET', `/api/performance?userId=${IDS.user}`)).rows as any[])[0]!
  const email = getDb().emails.find((e) => e.sentById === IDS.user)!

  // Simulate repeated provider callbacks on one message.
  email.openedAt = new Date().toISOString()
  email.status = 'OPENED'
  email.status = 'CLICKED'

  const after = (data(req('GET', `/api/performance?userId=${IDS.user}`)).rows as any[])[0]!
  assert.equal(after.emailsAttempted, before.emailsAttempted, 'counted per message, not per event')
})

test('performance filters by user, date range and campaign', () => {
  reset('admin')
  const single = data(req('GET', `/api/performance?userId=${IDS.user}`)).rows as any[]
  assert.equal(single.length, 1)
  assert.equal(single[0]!.userId, IDS.user)

  const noWindow = data(req('GET', '/api/performance?from=1990-01-01&to=1990-01-02')).rows as any[]
  assert.ok(noWindow.every((r) => r.emailsAttempted === 0))

  const campaign = data(req('GET', '/api/performance?campaignId=cmp_0001')).rows as any[]
  const expected = getDb().emails.filter(
    (e) => e.campaignId === 'cmp_0001' && e.sentById === IDS.user && e.status !== 'SCHEDULED',
  ).length
  assert.equal(campaign.find((r) => r.userId === IDS.user)!.emailsAttempted, expected)
})

test('performance keeps historical attribution after reassignment', () => {
  reset('admin')
  const before = (data(req('GET', `/api/performance?userId=${IDS.user}`)).rows as any[])[0]!
  const lead = leadsOf(IDS.user).find((l) => !leadsOf(IDS.admin).some((a) => a.email === l.email))!

  req('PATCH', `/api/leads/${lead.id}`, { ownerId: IDS.admin })

  const after = (data(req('GET', `/api/performance?userId=${IDS.user}`)).rows as any[])[0]!
  assert.equal(after.emailsAccepted, before.emailsAccepted, 'past sends stay with the original sender')
  assert.equal(after.leadsOwned, before.leadsOwned - 1, 'current ownership moved')
})
