/**
 * The sequence worker is scheduled, and its claim is a real fence.
 *
 * Two High findings meet here: the worker was implemented but nothing ever
 * started it (approved sequences only moved on a manual "send due"), and a
 * worker whose two-minute lease lapsed mid-send could finish by ID alone,
 * overwriting an item another worker had reclaimed.
 *
 * These tests pin: in-process scheduling is retired in favour of external
 * pg_cron triggers; a scheduled
 * pass queues and sends due steps (including a follow-up that only became
 * due after step 1 sent); and conditional finish/renewal reject a stale
 * claim, both directly and when the reclaim lands mid-processing.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { createHarness, seedBasics, type Harness } from './helpers/service-harness'

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

type Worker = typeof import('@/lib/server/worker')

/** A scheduled two-step batch for lead1: step 1 due, step 2 three days after it. */
async function seedBatch(h: Harness) {
  await h.prisma.outreachBatch.create({
    data: {
      id: 'b1', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1', createdById: 'owner1',
      name: 'Q3 sequence', state: 'SCHEDULED', senderAccountId: 'snd1', senderBrandId: 'brand1',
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

async function setup(backgroundJobs: 'true' | 'false') {
  const h = createHarness()
  await seedBasics(h.prisma)
  await seedBatch(h)
  process.env['BACKGROUND_JOBS_ENABLED'] = backgroundJobs
  const worker = h.load<Worker>('lib/server/worker.js')
  return { h, worker }
}

// ── external scheduling ────────────────────────────────────────────────────

test('in-process scheduler registers nothing; jobs are triggered externally', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const scheduler = h.load<typeof import('@/lib/jobs/scheduler')>('lib/jobs/scheduler.js')
  // No-op by design: Vercel has no long-lived process for node-cron, so
  // Supabase pg_cron triggers POST /api/cron/run per job instead. Calling
  // it must not throw or register timers, whatever the flag says.
  process.env['BACKGROUND_JOBS_ENABLED'] = 'false'
  scheduler.startScheduler()
  process.env['BACKGROUND_JOBS_ENABLED'] = 'true'
  scheduler.startScheduler()
  process.env['BACKGROUND_JOBS_ENABLED'] = 'false'
})

// ── scheduled pass ─────────────────────────────────────────────────────────
test('a legacy campaign job is cancelled before dispatch', async () => {
  const { h, worker } = await setup('true')
  await h.prisma.outreachBatch.update({ where: { id: 'b1' }, data: { state: 'PAUSED_BY_USER' } })
  await h.prisma.sendWorkItem.create({ data: {
    id: 'legacy', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1', leadId: 'lead1',
    source: 'CAMPAIGN', senderAccountId: 'snd1', subject: 'S', body: 'B', state: 'PENDING',
    runAfter: new Date(Date.now() - HOUR), idempotencyKey: 'old-campaign',
  } })
  await worker.runSequenceWorker({ workerId: 'sequence-worker:test' })
  const row = h.prisma.sendWorkItem.rows[0]!
  assert.equal(row['state'], 'CANCELLED')
  assert.equal(row['lastError'], 'CAMPAIGN_RETIRED')
  assert.equal(h.provider.calls.length, 0)
})

test('a scheduled pass queues and sends a due step, then its follow-up when that comes due', async () => {
  const { h, worker } = await setup('true')

  // Nothing is queued yet: approving only queued steps due at that moment,
  // and this batch was never manually sent. The pass must queue it itself.
  assert.equal(h.prisma.sendWorkItem.rows.length, 0)

  const first = await worker.runSequenceWorker({ workerId: 'sequence-worker:test' })
  assert.equal(first.enqueued, 1)
  assert.equal(first.sent, 1)
  assert.equal(first.stale, 0)
  assert.equal(h.provider.calls.length, 1)
  assert.equal(step(h, 'rs1')['state'], 'SENT')

  const nextDue = step(h, 'rs2')['dueAt'] as Date
  assert.ok(nextDue.getTime() > Date.now() + 2 * DAY, 'follow-up is due after its delay')

  // Not due yet: another pass sends nothing.
  const early = await worker.runSequenceWorker({ workerId: 'sequence-worker:test' })
  assert.equal(early.sent, 0)
  assert.equal(h.provider.calls.length, 1)

  // Three days pass. No manual send-due, no re-approval — the scheduled
  // pass queues the follow-up itself and sends it.
  await h.prisma.batchRecipientStep.update({
    where: { id: 'rs2' },
    data: { dueAt: new Date(Date.now() - HOUR) },
  })
  const second = await worker.runSequenceWorker({ workerId: 'sequence-worker:test' })
  assert.equal(second.enqueued, 1)
  assert.equal(second.sent, 1)
  assert.equal(h.provider.calls.length, 2)
  assert.equal(step(h, 'rs2')['state'], 'SENT')

  process.env['BACKGROUND_JOBS_ENABLED'] = 'false'
})

test('the scheduled pass refuses to run while background jobs are disabled', async () => {
  const { h, worker } = await setup('false')

  const result = await worker.runSequenceWorker({ workerId: 'sequence-worker:test' })

  assert.equal(result.claimed, 0)
  assert.equal(result.enqueued, 0)
  assert.match(result.message ?? '', /disabled/i)
  assert.equal(h.provider.calls.length, 0)
  assert.equal(h.prisma.sendWorkItem.rows.length, 0, 'nothing is even queued while disabled')
})

// ── conditional finish / lease renewal ─────────────────────────────────────

test('conditional finish and renewal reject a stale claim and accept the owner', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  process.env['BACKGROUND_JOBS_ENABLED'] = 'true'
  const worker = h.load<Worker>('lib/server/worker.js')

  const lease = new Date(Date.now() + 60 * 1000)
  await h.prisma.sendWorkItem.create({
    data: {
      id: 'wi1', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1', leadId: 'lead1',
      senderAccountId: 'snd1', subject: 'S', body: 'B', state: 'CLAIMED',
      claimedBy: 'worker-b', leaseExpiresAt: lease,
      runAfter: new Date(Date.now() - HOUR), idempotencyKey: 'wi1',
    },
  })
  const row = () => h.prisma.sendWorkItem.rows[0]!

  // The stale worker can neither renew nor finish the reclaimed item.
  assert.equal(await worker.renewWorkItemLease('wi1', 'worker-a'), false)
  assert.equal(
    await worker.finishClaimedWorkItem('wi1', 'worker-a', {
      state: 'SUCCEEDED', claimedBy: null, leaseExpiresAt: null,
    }),
    false,
  )
  assert.equal(row()['state'], 'CLAIMED', 'stale finish wrote nothing')
  assert.equal(row()['claimedBy'], 'worker-b')

  // The owner renews (lease moves out) and finishes.
  assert.equal(await worker.renewWorkItemLease('wi1', 'worker-b'), true)
  assert.ok((row()['leaseExpiresAt'] as Date).getTime() > lease.getTime())
  assert.equal(
    await worker.finishClaimedWorkItem('wi1', 'worker-b', {
      state: 'SUCCEEDED', claimedBy: null, leaseExpiresAt: null,
    }),
    true,
  )
  assert.equal(row()['state'], 'SUCCEEDED')
  assert.equal(row()['claimedBy'], null)

  // Once finished, even the former owner cannot write again.
  assert.equal(
    await worker.finishClaimedWorkItem('wi1', 'worker-b', { state: 'FAILED' }),
    false,
  )
  assert.equal(row()['state'], 'SUCCEEDED')

  process.env['BACKGROUND_JOBS_ENABLED'] = 'false'
})

test('a reclaim during the pre-send checks stops the send and leaves the item to its new owner', async () => {
  const { h, worker } = await setup('true')

  // The lease lapses and another worker reclaims the item while this one is
  // still running its checks (modelled at the workspace lookup).
  const workspace = h.prisma.workspace as unknown as Record<string, unknown>
  const originalFindUnique = h.prisma.workspace.findUnique.bind(h.prisma.workspace)
  let flipped = false
  workspace['findUnique'] = async (args: Record<string, unknown>) => {
    if (!flipped && h.prisma.sendWorkItem.rows.length > 0) {
      flipped = true
      h.prisma.sendWorkItem.rows[0]!['claimedBy'] = 'other-worker'
    }
    return originalFindUnique(args)
  }

  const result = await worker.runSequenceWorker({ workerId: 'sequence-worker:test' })

  assert.equal(result.sent, 0)
  assert.equal(result.stale, 1)
  assert.equal(h.provider.calls.length, 0, 'a worker that lost its claim must not send')
  const item = h.prisma.sendWorkItem.rows[0]!
  assert.equal(item['state'], 'CLAIMED')
  assert.equal(item['claimedBy'], 'other-worker', 'the new owner keeps the item')
  assert.equal(step(h, 'rs1')['state'], 'PENDING', 'step state is left to the new owner')

  process.env['BACKGROUND_JOBS_ENABLED'] = 'false'
})

test('a reclaim during dispatch cannot be overwritten by the stale worker finishing', async () => {
  const { h, worker } = await setup('true')

  // The reclaim lands while dispatch is in flight (modelled at the email
  // log write). The message goes out, but the stale worker's SUCCEEDED
  // write must not land on the reclaimed item. The step IS recorded sent
  // (Phase 3): Gmail accepted it, and leaving it PENDING let a later
  // re-approval send the same step again under a new key.
  const emailLog = h.prisma.emailLog as unknown as Record<string, unknown>
  const originalCreate = h.prisma.emailLog.create.bind(h.prisma.emailLog)
  let flipped = false
  emailLog['create'] = async (args: Record<string, unknown>) => {
    const created = await originalCreate(args)
    if (!flipped && h.prisma.sendWorkItem.rows.length > 0) {
      flipped = true
      h.prisma.sendWorkItem.rows[0]!['claimedBy'] = 'other-worker'
    }
    return created
  }

  const result = await worker.runSequenceWorker({ workerId: 'sequence-worker:test' })

  assert.equal(h.provider.calls.length, 1, 'the in-flight send itself completed')
  assert.equal(result.sent, 0, 'the stale worker does not claim the outcome')
  assert.equal(result.stale, 1)
  const item = h.prisma.sendWorkItem.rows[0]!
  assert.equal(item['state'], 'CLAIMED', 'stale finish did not overwrite the reclaimed item')
  assert.equal(item['claimedBy'], 'other-worker')
  assert.equal(step(h, 'rs1')['state'], 'SENT', 'accepted step is recorded so it cannot be resent')

  process.env['BACKGROUND_JOBS_ENABLED'] = 'false'
})
