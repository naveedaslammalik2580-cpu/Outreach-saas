import test from 'node:test'
import assert from 'node:assert/strict'
import { createHarness, seedBasics } from './helpers/service-harness'
import { parseWindow, nextWindow, approvedWindow } from '@/lib/time/sendWindow'

const hours = { days: [1, 2, 3, 4, 5], start: '09:00', end: '17:00', zone: 'America/New_York' }
test('windows honor DST, weekends and exclusive closing time', () => {
  const friday = new Date('2026-03-06T22:00:00Z')
  assert.equal(nextWindow(friday, hours).toISOString(), '2026-03-09T13:00:00.000Z')
  const inHours = new Date('2026-03-09T13:00:45Z')
  assert.equal(nextWindow(inHours, hours), inHours)
  assert.equal(nextWindow(friday, null), friday)
  assert.equal(nextWindow(new Date('2026-12-28T03:59:00Z'), { ...hours, zone: 'Asia/Karachi' }).toISOString(), '2026-12-28T04:00:00.000Z')
})

test('only valid approval windows are used, older unrestricted approvals still work', () => {
  for (const invalid of [{ days: [] }, { days: [8] }, { start: '18:00' }, { zone: 'invalid' }, { end: '25:00' }]) {
    assert.equal(parseWindow({ ...hours, ...invalid }), null)
  }
  const approvals = [{ version: 2, sequenceJson: [{ sendWindow: hours }] }]
  assert.deepEqual(approvedWindow({ approvals, approvalVersion: 2 }), hours)
  assert.equal(approvedWindow({ approvals, approvalVersion: 1 }), null)
})

async function fixture() {
  const h = createHarness()
  await seedBasics(h.prisma)
  const scheduler = h.load<typeof import('@/lib/server/scheduledMail')>('lib/server/scheduledMail.js')
  const input = {
    workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1', senderAccountId: 'snd1', leadId: 'lead1',
    operation: 'manual:lead1:owner1:nonce123456789012345', subject: 'Introduction', body: 'Hello',
    runAfter: new Date(Date.now() + 3600000),
  }
  return { h, scheduler, input }
}

test('past, invalid and timezone-free dates cannot schedule an email', async () => {
  const { scheduler } = await fixture()
  for (const value of [null, '', '2000-01-01T12:00:00Z', '2099-02-30T12:00Z', '2099-01-01T12:00']) {
    assert.equal(scheduler.futureTime(value), null)
  }
  assert.ok(scheduler.futureTime('2099-01-01T12:00:00.000Z'))
})

test('scheduling is replay-safe and blocks changed content and cross-tab duplication', async () => {
  const { h, scheduler, input } = await fixture()
  const first = await scheduler.scheduleManual(input)
  assert.ok('id' in first)
  assert.deepEqual(await scheduler.scheduleManual(input), first)
  assert.ok((await scheduler.scheduleManual({ ...input, subject: 'Changed' })).error)
  assert.ok((await scheduler.scheduleManual({ ...input, operation: 'other-tab' })).error)
  const dispatch = h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js')
  const result = await dispatch.dispatchOutreach({ ...input, source: 'MANUAL', idempotencyKey: 'different' })
  assert.equal(result.reason, 'ALREADY_QUEUED')
  assert.equal(h.prisma.sendWorkItem.rows.length, 1)
  assert.equal(h.provider.calls.length, 0)
})

test('another owner, workspace or brand cannot schedule this mailbox', async () => {
  const { h, scheduler, input } = await fixture()
  for (const patch of [{ workspaceId: 'foreign' }, { ownerId: 'admin1' }, { brandId: 'other' }]) {
    assert.ok((await scheduler.scheduleManual({ ...input, ...patch })).error)
  }
  assert.equal(h.prisma.sendWorkItem.rows.length, 0)
})

for (const change of ['none', 'cancelled', 'reply', 'address', 'sequence', 'unsubscribed']) {
  test('scheduled message is checked at dispatch and never duplicated: ' + change, async () => {
    const { h, scheduler, input } = await fixture()
    assert.ok('id' in await scheduler.scheduleManual(input))
    const item = h.prisma.sendWorkItem.rows[0]!
    const lead = h.prisma.lead.rows[0]!
    const worker = h.load<typeof import('@/lib/server/worker')>('lib/server/worker.js')
    process.env['BACKGROUND_JOBS_ENABLED'] = 'true'
    // The fake does not implement the nested active-sequence relation.
    h.prisma.outreachBatch.findFirst = async () => change === 'sequence' ? { id: 'new', name: 'New' } : null
    h.provider.onRefresh = () => {}
    try {
      await worker.runSendWorker({ workerId: 'early' })
      assert.equal(h.provider.calls.length, 0)
      item['runAfter'] = new Date(0)
      if (change === 'reply') lead['repliedAt'] = new Date()
      if (change === 'address') lead['email'] = 'different@example.invalid'
      if (change === 'unsubscribed') lead['unsubscribed'] = true
      if (change === 'cancelled') item['state'] = 'CANCELLED'
      await worker.runSendWorker({ workerId: 'due' })
      await worker.runSendWorker({ workerId: 'later' })
      assert.equal(h.provider.calls.length, change === 'none' ? 1 : 0)
      assert.equal(item['state'], change === 'none' ? 'SUCCEEDED' : 'CANCELLED')
    } finally { process.env['BACKGROUND_JOBS_ENABLED'] = 'false' }
  })
}

test('the standalone retry scheduler cannot duplicate a scheduled worker attempt', async () => {
  const { h } = await fixture()
  const engine = h.load<typeof import('@/lib/retry/engine')>('lib/retry/engine.js')
  await h.prisma.emailLog.create({ data: {
    workspaceId: 'ws1', brandId: 'brand1', leadId: 'lead1', ownerId: 'owner1', source: 'MANUAL',
    senderAccountId: 'snd1', status: 'FAILED', outcome: 'FAILED', provider: 'gmail',
    subject: 'Hi', body: 'Body', idempotencyKey: 'scheduled:manual:lead1:owner1:n:hash:attempt:0',
  } })
  assert.equal((await engine.scheduleFailedEmailRetries()).scheduled, 0)
  assert.equal(h.prisma.emailRetry.rows.length, 0)
})

test('a batch preparation failure still drains due manual mail once and reports failure', async () => {
  const { h, scheduler, input } = await fixture()
  assert.ok('id' in await scheduler.scheduleManual(input))
  h.prisma.sendWorkItem.rows[0]!['runAfter'] = new Date(0)
  h.prisma.outreachBatch.updateMany = async () => { throw new Error('batch preparation unavailable') }
  h.prisma.outreachBatch.findFirst = async () => null
  const worker = h.load<typeof import('@/lib/server/worker')>('lib/server/worker.js')
  const previous = process.env.BACKGROUND_JOBS_ENABLED
  process.env.BACKGROUND_JOBS_ENABLED = 'true'
  try {
    for (const workerId of ['first', 'retry']) {
      await assert.rejects(worker.runSequenceWorker({ workerId }), /Batch preparation failed/)
    }
    assert.equal(h.provider.calls.length, 1)
    assert.equal(h.prisma.sendWorkItem.rows[0]!['state'], 'SUCCEEDED')
  } finally {
    if (previous === undefined) delete process.env.BACKGROUND_JOBS_ENABLED
    else process.env.BACKGROUND_JOBS_ENABLED = previous
  }
})

test('lock contention skips a tick but a database failure rejects it', async () => {
  const h = createHarness()
  const lock = h.load<typeof import('@/lib/jobs/lock')>('lib/jobs/lock.js')
  h.prisma.$queryRaw = async () => []
  assert.equal(await lock.acquireJobLock('sequence-worker'), null)
  h.prisma.$queryRaw = async () => { throw new Error('sensitive database details') }
  await assert.rejects(lock.acquireJobLock('sequence-worker'), /Job lock database operation failed/)
})

test('worker status distinguishes last acquisition from completion and protects raw errors', () => {
  const h = createHarness()
  const { workerStatus, scheduledReason } = h.load<typeof import('@/lib/server/scheduleStatus')>('lib/server/scheduleStatus.js')
  const tick = { lockedAt: new Date(0), expiresAt: new Date(1000), lockedBy: 'private' }
  assert.equal(workerStatus(null, 2000), 'unknown')
  assert.equal(workerStatus(tick, 500), 'running')
  assert.equal(workerStatus(tick, 2000), 'unconfirmed')
  assert.equal(workerStatus({ ...tick, lockedBy: 'released:failed' }, 2000), 'failed')
  assert.equal(workerStatus({ ...tick, lockedBy: 'released:completed' }, 2000), 'completed')
  assert.equal(workerStatus(tick, 700000), 'late')
  assert.match(scheduledReason('FAILED', 'GMAIL_DISCONNECTED')!, /reconnect/)
  assert.doesNotMatch(scheduledReason('PENDING', 'private exception')!, /private/)
})

test('mailbox list uses the workspace day ledger even when the reset counter is stale', async () => {
  const { h } = await fixture()
  const quota = h.load<typeof import('@/lib/server/quota')>('lib/server/quota.js')
  const workspace = h.prisma.workspace.rows[0]!
  const day = quota.workspaceDay(new Date(), String(workspace['timezone'] ?? 'UTC'))
  h.prisma.senderAccountDayUsage.rows.push({ workspaceId: 'ws1', senderAccountId: 'snd1', day, count: 4 })
  const rows = await quota.withDailyUsage('ws1', [{ id: 'snd1', dailySent: 0 }, { id: 'snd2', dailySent: 9 }])
  assert.deepEqual(rows.map(r => r.dailySent), [4, 0])
})

test('overlap removal only accepts the reviewed subset of an unapproved owned batch', async () => {
  const { h } = await fixture()
  const service = h.load<typeof import('@/lib/server/batches')>('lib/server/batches.js')
  const batch = { id: 'draft', ownerId: 'owner1', workspaceId: 'ws1', brandId: 'brand1', state: 'DRAFT', approvalVersion: 0 }
  h.prisma.outreachBatch.rows.push(batch)
  h.prisma.batchRecipient.rows.push(
    { id: 'r1', batchId: 'draft', brandId: 'brand1', leadId: 'l1', leadEmail: 'one@example.invalid' },
    { id: 'r2', batchId: 'draft', brandId: 'brand1', leadId: 'l2', leadEmail: 'two@example.invalid' },
  )
  const original = h.prisma.batchRecipient.findMany.bind(h.prisma.batchRecipient)
  h.prisma.batchRecipient.findMany = async args => args?.['select']
    ? [{ leadId: 'other', leadEmail: 'ONE@example.invalid', batch: { name: 'Existing' } }]
    : original(args)
  const exclude = (owner: string, ids: string[]) => service.excludeOverlaps(batch as never, owner, ids)
  assert.equal((await exclude('other', ['r1'])).ok, false)
  assert.equal((await exclude('owner1', ['r2'])).ok, false)
  batch.approvalVersion = 1
  assert.equal((await exclude('owner1', ['r1'])).ok, false)
  batch.approvalVersion = 0
  assert.equal((await exclude('owner1', ['r1'])).ok, true)
  assert.deepEqual(h.prisma.batchRecipient.rows.map(row => row['id']), ['r2'])
})
