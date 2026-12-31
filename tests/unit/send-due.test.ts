/**
 * Manual "Send due" for batch follow-ups.
 *
 * Follow-up steps used to depend on a worker nothing ever started, so they sat
 * as "Waiting" forever. `sendDueForBatch` sends a batch's due steps on request,
 * through the worker's own pipeline, with background jobs switched off. These
 * tests drive that pipeline against the fake database and the route module
 * itself, and assert the checks that must hold at send time.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { NextRequest } from 'next/server'

import { createHarness, seedBasics, type Harness } from './helpers/service-harness'

type SendDueRoute = typeof import('../../app/api/batches/[id]/send-due/route')

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

/** A scheduled two-step batch for lead1: step 1 due, step 2 three days after it. */
async function seedBatch(h: Harness, options: { step2DelayDays?: number } = {}) {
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
  await h.prisma.batchStep.create({ data: { id: 'bs2', batchId: 'b1', stepNumber: 2, delayDays: options.step2DelayDays ?? 3, subject: 'Following up', body: 'Second' } })
  await h.prisma.batchRecipient.create({
    data: { id: 'r1', brandId: 'brand1', batchId: 'b1', leadId: 'lead1', leadEmail: 'lea.dee@example.com', leadName: 'Lea Dee', leadCompany: 'Dee Ltd' },
  })
  await h.prisma.batchRecipientStep.create({ data: { id: 'rs1', brandId: 'brand1', recipientId: 'r1', stepNumber: 1, dueAt: new Date(Date.now() - HOUR) } })
  await h.prisma.batchRecipientStep.create({ data: { id: 'rs2', brandId: 'brand1', recipientId: 'r1', stepNumber: 2 } })
}

const step = (h: Harness, id: string) => h.prisma.batchRecipientStep.rows.find((r) => r['id'] === id)!

async function setup(options: { step2DelayDays?: number } = {}) {
  const h = createHarness()
  await seedBasics(h.prisma)
  await seedBatch(h, options)
  process.env['BACKGROUND_JOBS_ENABLED'] = 'false'
  const worker = h.load<typeof import('@/lib/server/worker')>('lib/server/worker.js')
  const run = () => worker.sendDueForBatch({ batchId: 'b1', workspaceId: 'ws1', actorId: 'owner1' })
  return { h, run }
}
test('a missing Gmail connection defers an approved step without a delivery attempt', async () => {
  const { h, run } = await setup()
  h.prisma.senderAccount.rows[0]!['mailboxConnection'] = null
  const result = await run()
  assert.equal(result.sent, 0)
  assert.equal(h.provider.calls.length, 0)
  assert.equal(step(h, 'rs1')['state'], 'PENDING')
  const work = h.prisma.sendWorkItem.rows[0]!
  assert.equal(work['lastError'], 'GMAIL_DISCONNECTED')
  assert.ok((work['runAfter'] as Date).getTime() > Date.now())
})

test('sends a due step with background jobs disabled, links the email and schedules the next step', async () => {
  const { h, run } = await setup()

  const result = await run()

  assert.deepEqual(result, { sent: 1, failed: 0, skipped: 0, uncertain: 0, remaining: 1, dueRemaining: 0 })
  assert.equal(h.provider.calls.length, 1)
  assert.equal(step(h, 'rs1')['state'], 'SENT')
  const log = h.prisma.emailLog.rows[0]!
  assert.equal(step(h, 'rs1')['emailLogId'], log['id'], 'the step links to the email it produced')
  assert.equal(log['batchId'], 'b1')

  const next = step(h, 'rs2')['dueAt'] as Date
  assert.ok(next, 'step 2 now has a due time')
  assert.ok(next.getTime() > Date.now() + 2 * DAY, 'step 2 is due after its delay, not now')

  const activity = h.prisma.activityLog.rows.map((r) => r['action'])
  assert.deepEqual(activity, ['SEQUENCE_STEP_SENT'], 'each attempt is logged')
})

test('a second run sends nothing when no further step is due', async () => {
  const { h, run } = await setup()
  await run()
  const again = await run()
  assert.equal(again.sent, 0)
  assert.equal(h.provider.calls.length, 1, 'no duplicate send')
})

test('a follow-up with no delay goes out in the same run', async () => {
  const { h, run } = await setup({ step2DelayDays: 0 })
  const result = await run()
  assert.equal(result.sent, 2)
  assert.equal(result.remaining, 0)
  assert.equal(step(h, 'rs2')['state'], 'SENT')
})

test('a lead who replied after approval is skipped, not followed up', async () => {
  const { h, run } = await setup()
  await h.prisma.lead.update({ where: { id: 'lead1' }, data: { repliedAt: new Date(Date.now() - 30 * 60 * 1000) } })

  const result = await run()

  assert.equal(result.sent, 0)
  assert.equal(result.skipped, 1)
  assert.equal(h.provider.calls.length, 0)
  assert.equal(step(h, 'rs1')['stopReason'], 'LEAD_REPLIED')
  assert.equal(step(h, 'rs2')['state'], 'SKIPPED', 'the rest of the sequence stops too')
})

test('an unsubscribed lead is skipped', async () => {
  const { h, run } = await setup()
  await h.prisma.lead.update({ where: { id: 'lead1' }, data: { unsubscribed: true } })
  const result = await run()
  assert.equal(result.skipped, 1)
  assert.equal(h.provider.calls.length, 0)
})

test('an inactive sender fails the step with its reason and sends nothing', async () => {
  const { h, run } = await setup()
  await h.prisma.senderAccount.update({ where: { id: 'snd1' }, data: { isActive: false } })

  const result = await run()

  assert.equal(result.failed, 1)
  assert.equal(h.provider.calls.length, 0)
  assert.equal(h.prisma.activityLog.rows[0]!['action'], 'SEQUENCE_STEP_FAILED')
})

// ── the route ───────────────────────────────────────────────────────────────

let actorId = 'owner1'

function installAuth() {
  const authPath = path.resolve(__dirname, '../../lib/auth/withAuth.js')
  require.cache[authPath] = {
    id: authPath,
    filename: authPath,
    loaded: true,
    exports: {
      withAuth:
        (handler: (req: NextRequest, ctx: { userId: string; workspaceId: string }) => Promise<Response>) =>
          (req: NextRequest) => handler(req, { userId: actorId, workspaceId: 'forged' }),
    },
  } as NodeJS.Module
}

async function routeSetup() {
  const { h } = await setup()
  installAuth()
  const route = h.load<SendDueRoute>('app/api/batches/[id]/send-due/route.js')
  const post = () => route.POST(new NextRequest('http://localhost/x', { method: 'POST' }), { params: Promise.resolve({ id: 'b1' }) })
  return { h, post }
}

test('the route sends and answers a JSON summary', async () => {
  const { post } = await routeSetup()
  actorId = 'owner1'
  const res = await post()
  assert.equal(res.status, 200)
  const body = (await res.json()) as { data: { sent: number; remaining: number } }
  assert.equal(body.data.sent, 1)
  assert.equal(body.data.remaining, 1)
})

test('the route refuses while email delivery is disabled and marks nothing failed', async () => {
  const { h, post } = await routeSetup()
  actorId = 'owner1'
  process.env['EMAIL_DELIVERY_ENABLED'] = 'false'
  try {
    assert.equal((await post()).status, 503)
  } finally {
    process.env['EMAIL_DELIVERY_ENABLED'] = 'true'
  }
  assert.equal(h.provider.calls.length, 0)
  assert.equal(step(h, 'rs1')['state'], 'PENDING')
})

test('only the owner can trigger sending and a paused batch does not send', async () => {
  const { h, post } = await routeSetup()
  await h.prisma.user.create({ data: { id: 'other1', name: 'Other', email: 'other@example.com', role: 'USER', workspaceId: 'ws1' } })
  await h.prisma.brandMembership.create({ data: { workspaceId: 'ws1', userId: 'other1', brandId: 'brand1' } })

  actorId = 'other1'
  assert.equal((await post()).status, 404, 'a colleague’s batch reads as not found')

  actorId = 'admin1'
  assert.equal((await post()).status, 403)
  actorId = 'owner1'
  await h.prisma.outreachBatch.update({ where: { id: 'b1' }, data: { state: 'PAUSED_BY_USER' } })
  assert.equal((await post()).status, 409)
  assert.equal(h.provider.calls.length, 0)
})
