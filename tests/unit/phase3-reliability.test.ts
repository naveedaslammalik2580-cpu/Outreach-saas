/**
 * Phase 3 — email sending reliability and duplicate prevention.
 *
 * Regression tests for the critical paths: pause/resume must not strand or
 * repeat work, a threshold-paused batch must not send without resume, an
 * uncertain provider outcome must never be blindly resent, disconnected
 * Gmail defers instead of killing the step, quota reservations cannot
 * overshoot, and the retry scheduler must not resurrect dead-lettered or
 * uncertain attempts.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { createHarness, seedBasics, type Harness } from './helpers/service-harness'

const HOUR = 60 * 60 * 1000

type Worker = typeof import('@/lib/server/worker')
type Batches = typeof import('@/lib/server/batches')

async function seedBatch(h: Harness, state = 'SCHEDULED') {
  await h.prisma.outreachBatch.create({
    data: {
      id: 'b1', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1', createdById: 'owner1',
      name: 'Phase3', state, senderAccountId: 'snd1', senderBrandId: 'brand1',
      scheduledAt: new Date(Date.now() - HOUR), approvalVersion: 1,
      approvedAt: new Date(Date.now() - 2 * HOUR), approvedById: 'owner1',
      createdAt: new Date(), updatedAt: new Date(),
    },
  })
  await h.prisma.batchStep.create({ data: { id: 'bs1', batchId: 'b1', stepNumber: 1, delayDays: 0, subject: 'Hello', body: 'First' } })
  await h.prisma.batchStep.create({ data: { id: 'bs2', batchId: 'b1', stepNumber: 2, delayDays: 3, subject: 'Following up', body: 'Second' } })
  await h.prisma.batchRecipient.create({
    data: { id: 'r1', brandId: 'brand1', batchId: 'b1', leadId: 'lead1', leadEmail: 'lea.dee@example.com', leadName: 'Lea Dee', leadCompany: 'Dee Ltd' },
  })
  await h.prisma.batchRecipientStep.create({ data: { id: 'rs1', brandId: 'brand1', recipientId: 'r1', stepNumber: 1, dueAt: new Date(Date.now() - HOUR) } })
  await h.prisma.batchRecipientStep.create({ data: { id: 'rs2', brandId: 'brand1', recipientId: 'r1', stepNumber: 2 } })
}

const step = (h: Harness, id: string) => h.prisma.batchRecipientStep.rows.find((r) => r['id'] === id)!
const batchRow = (h: Harness) => h.prisma.outreachBatch.rows.find((r) => r['id'] === 'b1')!

async function setup(state = 'SCHEDULED') {
  const h = createHarness()
  await seedBasics(h.prisma)
  await seedBatch(h, state)
  process.env['BACKGROUND_JOBS_ENABLED'] = 'true'
  const worker = h.load<Worker>('lib/server/worker.js')
  const batches = h.load<Batches>('lib/server/batches.js')
  return { h, worker, batches }
}

test('pause cancels queued work and resume reactivates it exactly once', async () => {
  const { h, worker, batches } = await setup()
  const loaded = await batches.loadBatch('b1', 'ws1')
  assert.ok(loaded)
  // Queue the due step, then pause before it sends.
  await batches.enqueueDueWork(loaded)
  assert.equal(h.prisma.sendWorkItem.rows.length, 1)

  const paused = await batches.pauseBatch(loaded)
  assert.equal(paused.ok, true)
  assert.equal(h.prisma.sendWorkItem.rows[0]!['state'], 'CANCELLED')

  // While paused the worker sends nothing.
  await worker.runSequenceWorker({ workerId: 'w1' })
  assert.equal(h.provider.calls.length, 0)

  const resumed = await batches.resumeBatch(paused.ok ? paused.value : loaded)
  assert.equal(resumed.ok, true)
  const result = await worker.runSequenceWorker({ workerId: 'w1' })
  assert.equal(result.sent, 1, 'resumed batch sends the queued step')
  assert.equal(h.provider.calls.length, 1)
  assert.equal(step(h, 'rs1')['state'], 'SENT')

  // A second pass repeats nothing.
  await worker.runSequenceWorker({ workerId: 'w1' })
  assert.equal(h.provider.calls.length, 1)
  process.env['BACKGROUND_JOBS_ENABLED'] = 'false'
})

test('a legacy threshold-paused batch auto-resumes and sends when capacity exists', async () => {
  const { h, worker } = await setup('PAUSED_SENDER_CHANGE_REQUIRED')
  h.prisma.outreachBatch.rows[0]!['pausedReason'] = 'SENDER_THRESHOLD_REACHED'
  // A due work item survived the pause (e.g. claimed at pause time).
  await h.prisma.sendWorkItem.create({ data: {
    id: 'wi1', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1', leadId: 'lead1',
    batchId: 'b1', batchStepNumber: 1, approvalVersion: 1, senderAccountId: 'snd1',
    subject: 'Hello', body: 'First', state: 'PENDING',
    runAfter: new Date(Date.now() - HOUR), idempotencyKey: 'seq:b1:r1:1:v1',
  } })
  await worker.runSequenceWorker({ workerId: 'w1' })
  assert.equal(h.provider.calls.length, 1, 'daily-limit pause resumes automatically')
  assert.equal(step(h, 'rs1')['state'], 'SENT')
  process.env['BACKGROUND_JOBS_ENABLED'] = 'false'
})

test('cancelled batch sends nothing further', async () => {
  const { h, worker, batches } = await setup()
  const loaded = await batches.loadBatch('b1', 'ws1')
  assert.ok(loaded)
  const cancelled = await batches.cancelBatch(loaded)
  assert.equal(cancelled.ok, true)
  await worker.runSequenceWorker({ workerId: 'w1' })
  assert.equal(h.provider.calls.length, 0)
  assert.equal(batchRow(h)['state'], 'CANCELLED')
  process.env['BACKGROUND_JOBS_ENABLED'] = 'false'
})

test('provider timeout is uncertain and never blindly resent', async () => {
  const { h, worker } = await setup()
  h.provider.behaviour = 'timeout'
  await worker.runSequenceWorker({ workerId: 'w1' })
  assert.equal(h.provider.calls.length, 1)
  const item = h.prisma.sendWorkItem.rows[0]!
  assert.equal(item['state'], 'UNCERTAIN')
  assert.equal(step(h, 'rs1')['state'], 'FAILED')
  // Further passes must not resend the possibly-delivered message.
  h.provider.behaviour = 'accept'
  await worker.runSequenceWorker({ workerId: 'w1' })
  await worker.runSequenceWorker({ workerId: 'w1' })
  assert.equal(h.provider.calls.length, 1, 'no automatic duplicate after uncertain outcome')
  process.env['BACKGROUND_JOBS_ENABLED'] = 'false'
})

test('suppression after queueing stops the dispatch', async () => {
  const { h, worker, batches } = await setup()
  const loaded = await batches.loadBatch('b1', 'ws1')
  assert.ok(loaded)
  await batches.enqueueDueWork(loaded)
  await h.prisma.emailSuppression.create({
    data: { id: 'sup1', workspaceId: 'ws1', email: 'lea.dee@example.com', reason: 'unsubscribe' },
  })
  await worker.runSequenceWorker({ workerId: 'w1' })
  assert.equal(h.provider.calls.length, 0, 'suppressed recipient is never dispatched')
  process.env['BACKGROUND_JOBS_ENABLED'] = 'false'
})

test('classifyFailure: rate limit honours Retry-After, disconnect defers, invalid is permanent', async () => {
  const h = createHarness()
  const policy = h.load<typeof import('@/lib/server/retryPolicy')>('lib/server/retryPolicy.js')
  const limited = policy.classifyFailure('GMAIL_RATE_LIMITED', 'slow down', 20 * 60 * 1000)
  assert.equal(limited.retryable, true)
  assert.ok(limited.backoffMs(0) >= 20 * 60 * 1000, 'Retry-After is a floor')
  for (const code of ['GMAIL_DISCONNECTED', 'GMAIL_AUTH_EXPIRED', 'GMAIL_DAILY_LIMIT', 'SENDER_THRESHOLD_REACHED']) {
    assert.equal(policy.classifyFailure(code, 'x').retryable, false, code)
    assert.equal(policy.classifyFailure(code, 'x').reason, code)
  }
  assert.equal(policy.classifyFailure('INVALID_RECIPIENT', 'bad').retryable, false)
  assert.equal(policy.classifyFailure('PROVIDER_UNCERTAIN', 'timeout').retryable, false)
  assert.equal(policy.classifyFailure('GMAIL_TEMPORARY', 'blip').retryable, true)
})

test('nextWorkspaceMidnight lands on local midnight across DST and Karachi', async () => {
  const h = createHarness()
  const quota = h.load<typeof import('@/lib/server/quota')>('lib/server/quota.js')
  // Asia/Karachi is UTC+5 year-round: 2026-12-26T10:00Z = 15:00 PKT,
  // next midnight PKT = 2026-12-26T19:00Z.
  assert.equal(
    quota.nextWorkspaceMidnight(new Date('2026-12-26T10:00:00Z'), 'Asia/Karachi').toISOString(),
    '2026-12-26T19:00:00.000Z',
  )
  // US spring forward 2026-03-08: 2026-03-07T17:00Z = 12:00 EST.
  // Next local midnight is 2026-03-08T05:00Z (still EST at midnight).
  assert.equal(
    quota.nextWorkspaceMidnight(new Date('2026-03-07T17:00:00Z'), 'America/New_York').toISOString(),
    '2026-03-08T05:00:00.000Z',
  )
  // The following day is the 23-hour DST day: midnight 2026-03-09 EDT = 04:00Z.
  assert.equal(
    quota.nextWorkspaceMidnight(new Date('2026-03-08T17:00:00Z'), 'America/New_York').toISOString(),
    '2026-03-09T04:00:00.000Z',
  )
})

test('concurrent quota reservations cannot exceed the daily limit', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const quota = h.load<typeof import('@/lib/server/quota')>('lib/server/quota.js')
  const key = { sender: { workspaceId: 'ws1', senderAccountId: 'snd1', day: '2026-12-26', limit: 2 } }
  const results = await Promise.all(
    Array.from({ length: 5 }, () => quota.reserveDispatchCapacity(key)),
  )
  assert.equal(results.filter((r) => r.ok).length, 2)
  const usage = h.prisma.senderAccountDayUsage.rows[0]!
  assert.equal(usage['count'], 2)
})

test('retry scheduler skips dead-lettered and uncertain-attempt logs', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const engine = h.load<typeof import('@/lib/retry/engine')>('lib/retry/engine.js')
  const base = {
    workspaceId: 'ws1', brandId: 'brand1', leadId: 'lead1', ownerId: 'owner1',
    senderAccountId: 'snd1', status: 'FAILED', outcome: 'FAILED',
    subject: 'S', body: 'B', createdAt: new Date(Date.now() - HOUR),
  }
  // Dead-lettered original: never rescheduled.
  await h.prisma.emailLog.create({ data: { ...base, id: 'log-dead', idempotencyKey: 'k-dead' } })
  await h.prisma.emailDeadLetter.create({ data: { id: 'dl1', emailLogId: 'log-dead', reason: 'INVALID_RECIPIENT' } })
  // Original whose retry attempt is UNCERTAIN: rescheduling could duplicate.
  await h.prisma.emailLog.create({ data: { ...base, id: 'log-unc', idempotencyKey: 'k-unc' } })
  await h.prisma.emailLog.create({ data: {
    ...base, id: 'log-unc-attempt', status: 'SCHEDULED', outcome: 'UNCERTAIN',
    idempotencyKey: 'retry:log-unc:1',
  } })
  const result = await engine.scheduleFailedEmailRetries()
  assert.equal(result.scheduled, 0)
  assert.equal(h.prisma.emailRetry.rows.length, 0)
})

test('duplicate recipient email inside one batch blocks approval', async () => {
  const { h, batches } = await setup()
  await h.prisma.lead.create({ data: {
    id: 'lead2', brandId: 'brand1', firstName: 'Lea', lastName: 'Copy',
    email: 'LEA.DEE@example.com', normalizedEmail: 'lea.dee@example.com',
    ownerId: 'owner2', workspaceId: 'ws1', unsubscribed: false, emailStatus: 'ok', stage: 'NEW',
  } })
  await h.prisma.batchRecipient.create({
    data: { id: 'r2', brandId: 'brand1', batchId: 'b1', leadId: 'lead2', leadEmail: 'lea.dee@example.com', leadName: 'Lea Copy' },
  })
  await h.prisma.batchRecipientStep.create({ data: { id: 'rs3', brandId: 'brand1', recipientId: 'r2', stepNumber: 1, dueAt: new Date() } })
  const loaded = await batches.loadBatch('b1', 'ws1')
  assert.ok(loaded)
  const blocker = await batches.approvalBlocker(loaded)
  assert.match(blocker ?? '', /duplicate/i)
  process.env['BACKGROUND_JOBS_ENABLED'] = 'false'
})

for (const reason of ['daily-limit', 'disconnected'] as const) {
  test('a definite Gmail ' + reason + ' deferral can send after recovery without spending a retry', async () => {
    const { h, worker } = await setup()
    h.provider.behaviour = reason
    await worker.runSequenceWorker({ workerId: 'first-worker' })
    const item = h.prisma.sendWorkItem.rows[0]!
    assert.equal(item['state'], 'PENDING')
    assert.equal(item['attempts'], 0)
    assert.equal(h.provider.calls.length, 1)
    assert.ok((item['runAfter'] as Date).getTime() > Date.now())
    h.provider.behaviour = 'accept'
    item['runAfter'] = new Date(0)
    await worker.runSequenceWorker({ workerId: 'replacement-worker' })
    assert.equal(h.provider.calls.length, 2)
    assert.equal(step(h, 'rs1')['state'], 'SENT')
    assert.equal(h.prisma.senderAccountDayUsage.rows[0]!['count'], 1)
    process.env['BACKGROUND_JOBS_ENABLED'] = 'false'
  })
}

for (const change of ['lost lease', 'new approval', 'changed email', 'unchanged']) {
  test('final Gmail eligibility check during refresh: ' + change, async () => {
    const { h, worker } = await setup()
    h.provider.onRefresh = () => {
      if (change === 'lost lease') h.prisma.sendWorkItem.rows[0]!['claimedBy'] = 'new-owner'
      if (change === 'new approval') batchRow(h)['approvalVersion'] = 2
      if (change === 'changed email') h.prisma.lead.rows[0]!['email'] = 'changed@example.invalid'
    }
    await worker.runSequenceWorker({ workerId: 'original-worker', max: 1 })
    assert.equal(h.provider.calls.length, change === 'unchanged' ? 1 : 0)
    process.env['BACKGROUND_JOBS_ENABLED'] = 'false'
  })
}

test('pause and resume preserve a Gmail quota delay even with local capacity', async () => {
  const { h, worker, batches } = await setup()
  h.provider.behaviour = 'daily-limit'
  await worker.runSequenceWorker({ workerId: 'initial' })
  const item = h.prisma.sendWorkItem.rows[0]!
  const wake = item['runAfter']
  const loaded = await batches.loadBatch('b1', 'ws1')
  assert.ok(loaded)
  const paused = await batches.pauseBatch(loaded)
  assert.ok(paused.ok)
  assert.ok((await batches.resumeBatch(paused.value)).ok)
  h.provider.behaviour = 'accept'
  await worker.runSequenceWorker({ workerId: 'after-resume' })
  assert.equal(item['runAfter'], wake)
  assert.equal(item['attempts'], 0)
  assert.equal(h.provider.calls.length, 1)
  process.env['BACKGROUND_JOBS_ENABLED'] = 'false'
})

test('the worker enforces the stored approval window on already queued work', async () => {
  const { h, worker } = await setup()
  const tomorrow = (new Date().getUTCDay() + 1) % 7
  const sendWindow = { days: [tomorrow], zone: 'UTC', start: '09:00', end: '17:00' }
  await h.prisma.batchApproval.create({ data: {
    id: 'approval', batchId: 'b1', version: 1, sequenceJson: [{ sendWindow }],
  } })
  await h.prisma.sendWorkItem.create({ data: {
    id: 'queued', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1', leadId: 'lead1',
    batchId: 'b1', batchStepNumber: 1, approvalVersion: 1, senderAccountId: 'snd1',
    subject: 'Hello', body: 'First', state: 'PENDING', runAfter: new Date(0),
    idempotencyKey: 'queued-before-approval',
  } })
  try {
    await worker.runSendWorker({ workerId: 'scheduled' })
    const item = h.prisma.sendWorkItem.rows[0]!
    assert.equal(item['state'], 'PENDING')
    assert.equal((item['runAfter'] as Date).getUTCDay(), tomorrow)
    assert.equal((item['runAfter'] as Date).getUTCHours(), 9)
    assert.equal(h.provider.calls.length, 0)
  } finally { process.env['BACKGROUND_JOBS_ENABLED'] = 'false' }
})
