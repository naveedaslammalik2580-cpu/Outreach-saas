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
