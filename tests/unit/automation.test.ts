/**
 * Rules introduced by the automation-first correction pass.
 *
 * Everything goes through the mock router, so a rule enforced only by hiding a
 * button in the UI would fail here.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildSimpleWorkbook, workbookFile } from '../fixtures/xlsx'

import { req, data, errorOf, reset, getDb, clearSenderCounters, IDS, uploadWorkbook } from './helpers/mock-api'
import { setClockForTesting } from '@/lib/workflow/clock'
import { isRecipientComplete } from '@/lib/workflow/sequence'

function leadsOf(userId: string) {
  return getDb().leads.filter((l) => l.ownerId === userId)
}

/** A lead with no reply, no unsubscribe and no prior email. */
function freshLead(userId: string) {
  const db = getDb()
  return leadsOf(userId).find(
    (l) => !l.repliedAt && !l.unsubscribed && !db.emails.some((e) => e.leadId === l.id),
  )!
}

// ── manual one-off sending ──────────────────────────────────────────────────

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

test('manual send may use any sender on the lead’s brand, whoever created it', () => {
  reset('user')
  clearSenderCounters()
  const lead = freshLead(IDS.user)
  // snd_0001 was created by the admin on the member's brand.
  const result = req('POST', `/api/leads/${lead.id}/send`, {
    senderAccountId: 'snd_0001',
    subject: 'Hello',
    body: 'Body',
  })
  assert.equal(result.status, 200)
})

test('manual send refuses a sender from another brand', () => {
  reset('admin')
  const lead = freshLead(IDS.user)
  // Pentium Solution's sender; the lead belongs to Tetragenuis.
  const result = req('POST', `/api/leads/${lead.id}/send`, {
    senderAccountId: 'brand_pentium_sender',
    subject: 'Hello',
    body: 'Body',
  })
  assert.equal(result.status, 404)
  assert.match(errorOf(result), /not found/i)
  assert.equal(getDb().emails.some((e) => e.leadId === lead.id), false)
})

test('an admin sending for a member uses the member’s sender and attributes both', () => {
  reset('admin')
  clearSenderCounters()
  const lead = freshLead(IDS.user)
  const result = req('POST', `/api/leads/${lead.id}/send`, {
    senderAccountId: 'snd_0002', // assigned to the member
    subject: 'Hello',
    body: 'Body',
  })
  assert.equal(result.status, 200)

  const log = getDb().emails.find((e) => e.id === data(result).emailLogId)!
  assert.equal(log.ownerId, IDS.user, 'outreach belongs to the lead owner')
  assert.equal(log.sentById, IDS.user)
  assert.equal(log.actingUserId, IDS.admin, 'the admin who pressed send is recorded')
  assert.equal(log.source, 'MANUAL')
})

test('manual send consumes the same daily counter as automated steps', () => {
  reset('user')
  const before = data(req('GET', '/api/sender-accounts?limit=50')).items.length
  assert.ok(before > 0)

  const lead = freshLead(IDS.user)
  req('POST', `/api/leads/${lead.id}/send`, {
    senderAccountId: 'snd_0002',
    subject: 'One',
    body: 'Body',
  })

  // snd_0002 starts the day at the threshold in the fixtures, so the very next
  // send must be refused rather than silently allowed.
  const second = req('POST', `/api/leads/${freshLead(IDS.user).id}/send`, {
    senderAccountId: 'snd_0002',
    subject: 'Two',
    body: 'Body',
  })
  assert.equal(second.status, 422)
  assert.match(errorOf(second), /successful sends today/i)
})

test('a rejected manual send does not consume the daily allowance', () => {
  reset('admin')
  const lead = freshLead(IDS.admin)
  const counterBefore = getDb().senderCounters.find(
    (c) => c.userId === IDS.admin && c.senderAccountId === 'snd_0001',
  )?.successCount

  const failed = req('POST', `/api/leads/${lead.id}/send`, {
    senderAccountId: 'snd_0001',
    subject: '!error trigger',
    body: 'Body',
  })
  assert.equal(failed.status, 500)

  const counterAfter = getDb().senderCounters.find(
    (c) => c.userId === IDS.admin && c.senderAccountId === 'snd_0001',
  )?.successCount
  assert.equal(counterAfter, counterBefore)
})

test('manual send to an unsubscribed lead is refused', () => {
  reset('admin')
  const unsub = getDb().leads.find((l) => l.unsubscribed && l.ownerId === IDS.admin)!
  const result = req('POST', `/api/leads/${unsub.id}/send`, {
    senderAccountId: 'snd_0001',
    subject: 'x',
    body: 'y',
  })
  assert.equal(result.status, 422)
})

test('a one-off send will not silently overlap a running sequence', () => {
  reset('admin')
  // bat_0003 is SCHEDULED for the admin's leads.
  const recipient = getDb().batchRecipients.find((r) => r.batchId === 'bat_0003')!
  const lead = getDb().leads.find((l) => l.id === recipient.leadId)!

  const blocked = req('POST', `/api/leads/${lead.id}/send`, {
    senderAccountId: 'snd_0001',
    subject: 'x',
    body: 'y',
  })
  assert.equal(blocked.status, 409)
  assert.match(errorOf(blocked), /pause that sequence/i)

  // Explicitly confirming the pause is allowed, and actually pauses it.
  const confirmed = req('POST', `/api/leads/${lead.id}/send`, {
    senderAccountId: 'snd_0001',
    subject: 'x',
    body: 'y',
    pauseSequence: true,
  })
  assert.equal(confirmed.status, 200)
  assert.equal(getDb().batches.find((b) => b.id === 'bat_0003')!.state, 'PAUSED_BY_USER')
})

// ── reply handling vs qualification ─────────────────────────────────────────

test('mark handled changes nothing except the reviewed flag', () => {
  reset('user')
  const lead = getDb().leads.find((l) => l.ownerId === IDS.user && l.repliedAt)!
  const before = {
    stage: lead.stage,
    qualification: lead.qualification,
    emails: getDb().emails.length,
    replies: getDb().replies.filter((r) => r.leadId === lead.id).length,
  }

  assert.equal(req('POST', `/api/leads/${lead.id}/mark-handled`).status, 200)

  const after = getDb().leads.find((l) => l.id === lead.id)!
  assert.equal(after.replyHandled, true)
  assert.equal(after.stage, before.stage, 'stage untouched')
  assert.equal(after.qualification, before.qualification, 'qualification untouched')
  assert.equal(getDb().emails.length, before.emails, 'nothing was sent')
  assert.equal(
    getDb().replies.filter((r) => r.leadId === lead.id).length,
    before.replies,
    'no reply history deleted',
  )
})

test('qualification is separate from pipeline stage', () => {
  reset('user')
  const lead = getDb().leads.find((l) => l.ownerId === IDS.user && l.repliedAt)!
  const stageBefore = lead.stage

  const result = req('PATCH', `/api/leads/${lead.id}/qualification`, {
    qualification: 'QUALIFIED',
  })
  assert.equal(result.status, 200)
  assert.equal(data(result).qualification, 'QUALIFIED')
  assert.equal(
    getDb().leads.find((l) => l.id === lead.id)!.stage,
    stageBefore,
    'qualifying never moves the lead to MEETING or CLOSED',
  )
})

test('qualification rejects values outside the documented set', () => {
  reset('user')
  const lead = leadsOf(IDS.user)[0]!
  assert.equal(
    req('PATCH', `/api/leads/${lead.id}/qualification`, { qualification: 'MEETING' }).status,
    400,
  )
})

test('a new reply needs attention again after an earlier one was handled', () => {
  reset('user')
  const lead = getDb().leads.find((l) => l.ownerId === IDS.user && l.repliedAt)!
  req('POST', `/api/leads/${lead.id}/mark-handled`)
  assert.equal(getDb().leads.find((l) => l.id === lead.id)!.replyHandled, true)

  // A fresh inbound reply arrives.
  assert.equal(req('POST', `/api/leads/${lead.id}/mark-replied`).status, 200)

  assert.equal(
    getDb().leads.find((l) => l.id === lead.id)!.replyHandled,
    false,
    'the lead is back in the needs-attention queue',
  )
  const queue = data(req('GET', '/api/leads/replies')).items as Array<{ id: string }>
  assert.ok(queue.some((l) => l.id === lead.id))
})

test('an external reply is recorded as manual, names the recorder, and stops outreach', () => {
  reset('admin')
  const recipient = getDb().batchRecipients.find((r) => r.batchId === 'bat_0003')!
  const lead = getDb().leads.find((l) => l.id === recipient.leadId)!

  const result = req('POST', `/api/leads/${lead.id}/external-reply`, {
    bodyText: 'They replied on the phone.',
  })
  assert.equal(result.status, 201)

  const reply = getDb().replies.find((r) => r.leadId === lead.id)!
  assert.equal(reply.source, 'MANUAL', 'never presented as provider-confirmed')
  assert.equal(reply.recordedByUserId, IDS.admin)
  assert.equal(reply.handled, false)

  const after = getDb().batchRecipients.find((r) => r.id === recipient.id)!
  assert.ok(
    after.steps.every((s) => s.state !== 'PENDING'),
    'remaining cold-outreach steps are stopped',
  )
})

// ── sequences ───────────────────────────────────────────────────────────────

function approvedBatchWithSteps() {
  reset('user')
  clearSenderCounters()
  // bat_0001 is the member's batch awaiting review.
  req('PUT', '/api/batches/bat_0001/steps', {
    steps: [
      { subject: 'Step one {{firstName}}', body: 'First body' },
      { subject: 'Step two', body: 'Second body', delayDays: 3 },
    ],
  })
  req('PATCH', '/api/batches/bat_0001', {
    senderAccountId: 'snd_0002',
    scheduledAt: new Date(Date.now() - 60_000).toISOString(),
  })
  return req('POST', '/api/batches/bat_0001/approve')
}

test('a sequence sends step one, then waits for the follow-up to fall due', () => {
  const restore = setClockForTesting(new Date())
  try {
    const approved = approvedBatchWithSteps()
    assert.equal(approved.status, 200)

    const first = data(req('POST', '/api/batches/bat_0001/simulate-send'))
    assert.ok(first.sentNow > 0, 'step one went out')

    // Immediately afterwards the follow-up is not due, so nothing more sends.
    const second = data(req('POST', '/api/batches/bat_0001/simulate-send'))
    assert.equal(second.sentNow, 0, 'the follow-up waits for its delay')

    const recipient = getDb().batchRecipients.find((r) => r.batchId === 'bat_0001')!
    const stepTwo = recipient.steps.find((s) => s.stepNumber === 2)!
    assert.equal(stepTwo.state, 'PENDING')
    assert.ok(stepTwo.dueAt, 'due time is measured from the accepted send')
  } finally {
    restore()
  }
})

test('repeated simulation calls never send the same step twice', () => {
  const restore = setClockForTesting(new Date())
  try {
    approvedBatchWithSteps()
    req('POST', '/api/batches/bat_0001/simulate-send')
    req('POST', '/api/batches/bat_0001/simulate-send')
    req('POST', '/api/batches/bat_0001/simulate-send')

    const recipients = getDb().batchRecipients.filter((r) => r.batchId === 'bat_0001')
    for (const recipient of recipients) {
      const sentSteps = recipient.steps.filter((s) => s.state === 'SENT')
      const stepNumbers = sentSteps.map((s) => s.stepNumber)
      assert.equal(new Set(stepNumbers).size, stepNumbers.length, 'no duplicate step sends')
    }
    const emails = getDb().emails.filter((e) => e.batchId === 'bat_0001')
    const perLeadStep = emails.map((e) => `${e.leadId}|${e.subject}`)
    assert.equal(new Set(perLeadStep).size, perLeadStep.length, 'no duplicate emails')
  } finally {
    restore()
  }
})

test('the follow-up sends once its delay has elapsed', () => {
  const base = new Date()
  let current = base
  const restore = setClockForTesting(() => current)
  try {
    approvedBatchWithSteps()
    req('POST', '/api/batches/bat_0001/simulate-send')

    // Advance past the 3-day delay.
    current = new Date(base.getTime() + 4 * 24 * 60 * 60 * 1000)
    const later = data(req('POST', '/api/batches/bat_0001/simulate-send'))
    assert.ok(later.sentNow > 0, 'the follow-up goes out once due')
  } finally {
    restore()
  }
})

test('a reply stops the remaining steps of a running sequence', () => {
  const restore = setClockForTesting(new Date())
  try {
    approvedBatchWithSteps()
    req('POST', '/api/batches/bat_0001/simulate-send')

    const recipient = getDb().batchRecipients.find((r) => r.batchId === 'bat_0001')!
    req('POST', `/api/leads/${recipient.leadId}/mark-replied`)

    const after = getDb().batchRecipients.find((r) => r.id === recipient.id)!
    assert.ok(isRecipientComplete(after), 'no step of this recipient is still pending')
    assert.equal(
      after.steps.find((s) => s.stepNumber === 2)!.stopReason,
      'LEAD_REPLIED',
    )
  } finally {
    restore()
  }
})

test('editing an approved sequence blocks sending until it is approved again', () => {
  const restore = setClockForTesting(new Date())
  try {
    approvedBatchWithSteps()

    // A material edit after approval.
    req('PUT', '/api/batches/bat_0001/steps', {
      steps: [
        { subject: 'Rewritten step one', body: 'Changed body' },
        { subject: 'Step two', body: 'Second body', delayDays: 3 },
      ],
    })

    const blocked = req('POST', '/api/batches/bat_0001/simulate-send')
    assert.equal(blocked.status, 409)
    assert.match(errorOf(blocked), /approve it again/i)

    // Re-approving clears the block.
    assert.equal(req('POST', '/api/batches/bat_0001/approve').status, 200)
    assert.equal(req('POST', '/api/batches/bat_0001/simulate-send').status, 200)
  } finally {
    restore()
  }
})

test('a batch only completes when every recipient sequence is terminal', () => {
  const base = new Date()
  let current = base
  const restore = setClockForTesting(() => current)
  try {
    approvedBatchWithSteps()
    req('POST', '/api/batches/bat_0001/simulate-send')

    assert.notEqual(
      getDb().batches.find((b) => b.id === 'bat_0001')!.state,
      'COMPLETED',
      'initial emails alone do not complete the batch',
    )

    current = new Date(base.getTime() + 10 * 24 * 60 * 60 * 1000)
    req('POST', '/api/batches/bat_0001/simulate-send')
    req('POST', '/api/batches/bat_0001/simulate-send')

    const recipients = getDb().batchRecipients.filter((r) => r.batchId === 'bat_0001')
    if (recipients.every(isRecipientComplete)) {
      assert.equal(getDb().batches.find((b) => b.id === 'bat_0001')!.state, 'COMPLETED')
    }
  } finally {
    restore()
  }
})

test('a sequence cannot exceed the documented step limit', () => {
  reset('user')
  const tooMany = Array.from({ length: 9 }, (_, i) => ({
    subject: `S${i + 1}`,
    body: 'Body',
    delayDays: 2,
  }))
  const result = req('PUT', '/api/batches/bat_0001/steps', { steps: tooMany })
  assert.equal(result.status, 422)
})

test('a step without a subject or body is rejected', () => {
  reset('user')
  const result = req('PUT', '/api/batches/bat_0001/steps', {
    steps: [{ subject: 'ok', body: 'ok' }, { subject: '', body: '' }],
  })
  assert.equal(result.status, 422)
  assert.match(errorOf(result), /Step 2 needs a subject/i)
})

// ── isolation still holds for the new routes ────────────────────────────────

test('members cannot reach another user’s batch steps or qualification', () => {
  reset('user')
  assert.equal(req('GET', '/api/batches/bat_0003/steps').status, 404)
  assert.equal(req('PUT', '/api/batches/bat_0003/steps', { steps: [] }).status, 404)

  const adminLead = leadsOf(IDS.admin)[0]!
  assert.equal(
    req('PATCH', `/api/leads/${adminLead.id}/qualification`, { qualification: 'QUALIFIED' }).status,
    404,
  )
  assert.equal(
    req('POST', `/api/leads/${adminLead.id}/external-reply`, { bodyText: 'x' }).status,
    404,
  )
})

test('an admin of another workspace cannot touch this workspace’s sequences', () => {
  reset('otherWorkspaceAdmin')
  assert.equal(req('GET', '/api/batches/bat_0001/steps').status, 404)
  assert.equal(req('POST', '/api/batches/bat_0001/simulate-send').status, 404)
})

// ── batch enrolment ─────────────────────────────────────────────────────────

test('leads are never silently appended to an approved batch', () => {
  reset('admin')
  const lead = leadsOf(IDS.admin).find(
    (l) => !getDb().batchRecipients.some((r) => r.leadId === l.id),
  )!
  // bat_0003 is already SCHEDULED.
  const result = req('POST', '/api/batches/bat_0003/leads', { leadIds: [lead.id] })
  assert.equal(result.status, 409)
  assert.match(errorOf(result), /already scheduled/i)
})

test('enrolling the same lead twice in one batch is refused, not duplicated', () => {
  reset('user')
  const existing = getDb().batchRecipients.find((r) => r.batchId === 'bat_0001')!
  const before = getDb().batchRecipients.filter((r) => r.batchId === 'bat_0001').length

  const result = data(req('POST', '/api/batches/bat_0001/leads', { leadIds: [existing.leadId] }))
  assert.equal(result.added, 0)
  assert.equal(result.duplicates.length, 1)
  assert.equal(getDb().batchRecipients.filter((r) => r.batchId === 'bat_0001').length, before)
})

test('a lead in another running sequence is not enrolled twice over', () => {
  reset('admin')
  // Give the admin an editable batch, then try to add a lead already in bat_0003.
  const enrolled = getDb().batchRecipients.find((r) => r.batchId === 'bat_0003')!
  const created = data(
    req('POST', '/api/batches', {
      name: 'Overlap test',
      leadIds: [leadsOf(IDS.admin).find((l) => l.id !== enrolled.leadId)!.id],
    }),
  )
  const result = data(
    req('POST', `/api/batches/${created.id}/leads`, { leadIds: [enrolled.leadId] }),
  )
  assert.equal(result.added, 0)
  assert.equal(result.overlapping.length, 1, 'overlap is reported, not silently accepted')
})

// ── deletion keeps history ──────────────────────────────────────────────────

test('deleting a lead cancels pending sends but keeps sent history', () => {
  reset('admin')
  const recipient = getDb().batchRecipients.find((r) => r.batchId === 'bat_0003')!
  const lead = getDb().leads.find((l) => l.id === recipient.leadId)!

  // Give it one sent email so there is history worth keeping.
  const sentBefore = getDb().emails.filter((e) => e.leadId === lead.id).length

  const result = req('DELETE', `/api/leads/${lead.id}`)
  assert.equal(result.status, 200)
  assert.equal(getDb().leads.some((l) => l.id === lead.id), false)
  assert.equal(
    getDb().emails.filter((e) => e.leadId === lead.id).length,
    sentBefore,
    'send history is retained for attribution',
  )
  const after = getDb().batchRecipients.find((r) => r.id === recipient.id)!
  assert.ok(after.steps.every((s) => s.state !== 'PENDING'), 'pending steps cancelled')
})

test("deleting a lead never touches another user's lead with the same address", async () => {
  reset('admin')
  const adminLead = leadsOf(IDS.admin)[0]!
  // Give the member a lead with the same address.
  await importOneFor(IDS.user, adminLead.email)
  const twin = leadsOf(IDS.user).find((l) => l.email === adminLead.email)!

  req('DELETE', `/api/leads/${adminLead.id}`)
  assert.ok(getDb().leads.some((l) => l.id === twin.id), "the other user's lead survives")
})

// ── notifications and metrics ───────────────────────────────────────────────

test('recording an external reply notifies without duplicating', () => {
  reset('user')
  const lead = leadsOf(IDS.user).find((l) => !l.repliedAt)!
  req('POST', `/api/leads/${lead.id}/external-reply`, { bodyText: 'Called back' })
  req('POST', `/api/leads/${lead.id}/external-reply`, { bodyText: 'Called back again' })

  const mine = data(req('GET', '/api/notifications')).items as Array<{ type: string; dedupeKey: string }>
  const external = mine.filter((n) => n.type === 'EXTERNAL_REPLY_RECORDED')
  assert.ok(external.length >= 1)
  assert.equal(
    new Set(external.map((n) => n.dedupeKey)).size,
    external.length,
    'each recorded reply gets its own notification, none repeated',
  )
})

test('metrics separate emails sent from unique leads contacted', () => {
  const restore = setClockForTesting(new Date())
  try {
    approvedBatchWithSteps()
    req('POST', '/api/batches/bat_0001/simulate-send')

    const row = (data(req('GET', '/api/performance')).rows as Array<{
      userId: string
      emailsSent: number
      uniqueLeadsContacted: number
      automatedSent: number
    }>).find((r) => r.userId === IDS.user)!

    assert.ok(row.emailsSent > 0)
    assert.ok(
      row.uniqueLeadsContacted <= row.emailsSent,
      'a multi-step sequence sends more emails than it contacts leads',
    )
    assert.ok(row.automatedSent > 0)
  } finally {
    restore()
  }
})

test('handling or qualifying a reply does not change how many replies exist', () => {
  reset('user')
  const before = getDb().replies.length
  const lead = getDb().leads.find((l) => l.ownerId === IDS.user && l.repliedAt)!

  req('POST', `/api/leads/${lead.id}/mark-handled`)
  req('PATCH', `/api/leads/${lead.id}/qualification`, { qualification: 'NOT_QUALIFIED' })

  assert.equal(getDb().replies.length, before)
})

// ── development-only simulation controls ────────────────────────────────────

test('development simulation controls are unavailable unless mock mode is on', () => {
  reset('user')
  const previous = process.env.NEXT_PUBLIC_MOCK_MODE
  process.env.NEXT_PUBLIC_MOCK_MODE = 'false'
  try {
    // Production builds can never satisfy isMockMode(), so these routes simply
    // do not exist there.
    assert.equal(req('GET', '/api/dev/clock').status, 404)
  } finally {
    process.env.NEXT_PUBLIC_MOCK_MODE = previous
  }
})

test('the dev clock advances simulated time and can be reset', () => {
  reset('user')
  process.env.NEXT_PUBLIC_MOCK_MODE = 'true'
  const start = data(req('GET', '/api/dev/clock')).simulatedNow as string
  const advanced = data(req('POST', '/api/dev/clock/advance?minutes=60')).simulatedNow as string
  assert.ok(new Date(advanced).getTime() > new Date(start).getTime())

  req('POST', '/api/dev/clock/reset')
  const reset2 = data(req('GET', '/api/dev/clock')).offsetMinutes as number
  assert.equal(reset2, 0)
})

test('the dev clock refuses an anonymous caller', () => {
  reset('user')
  process.env.NEXT_PUBLIC_MOCK_MODE = 'true'
  req('POST', '/api/auth/logout')
  assert.equal(req('GET', '/api/dev/clock').status, 401)
})
