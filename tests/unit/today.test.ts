import test from 'node:test'
import assert from 'node:assert/strict'
import { createHarness, seedBasics } from './helpers/service-harness'
import { brandScopedPath, setRequestBrand } from '@/lib/client/brands'
import type { Actor } from '@/lib/server/authz'

const actor: Actor = { userId: 'owner1', workspaceId: 'ws1', role: 'USER', isAdmin: false, name: 'Owner', email: 'owner@example.com' }
const now = new Date('2026-12-31T20:00:00Z')
const mine = { workspaceId: 'ws1', ownerId: 'owner1', brandId: 'brand1' }

test('Today sends the selected brand with the dashboard request', () => {
  setRequestBrand('brand1')
  try {
    assert.equal(brandScopedPath('/api/dashboard/today'), '/api/dashboard/today?brandId=brand1')
  } finally { setRequestBrand(undefined) }
})

test('Today scopes usage to the owner, workspace day and warmup cap', async () => {
  const h = createHarness()
  await seedBasics(h.prisma, { timezone: 'Asia/Karachi' })
  const { getToday } = h.load<typeof import('@/lib/server/today')>('lib/server/today.js')
  await h.prisma.senderAccountDayUsage.create({ data: { workspaceId: 'ws1', senderAccountId: 'snd1', day: '2027-01-01', count: 4 } })
  const summary = await getToday(actor, ['brand1'], now)
  assert.equal(summary.firstVisit, true)
  assert.deepEqual(summary.mailbox, { email: 'owner-sender@example.com', limit: 10, used: 4, accepted: 4 })
  assert.equal((await getToday(actor, [], now)).mailbox, null)
  await h.prisma.senderAccount.update({ where: { id: 'snd1' }, data: { mailboxConnection: { status: 'CONNECTED', ownerId: 'admin1' } } })
  assert.equal((await getToday(actor, ['brand1'], now)).mailbox, null)
})

test('Today separates delayed work and orders the next sends without exposing other scopes', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const { getToday } = h.load<typeof import('@/lib/server/today')>('lib/server/today.js')
  const task = { ...mine, batchId: null, source: 'MANUAL', state: 'PENDING', subject: 'Test', runAfter: new Date(now.getTime() - 301000) }
  for (const [i, patch] of [{}, { ownerId: 'admin1' }, { brandId: 'other' }, { workspaceId: 'other' }, { state: 'CANCELLED' }, { runAfter: new Date(now.getTime() + 60000) }].entries()) {
    await h.prisma.sendWorkItem.create({ data: { ...task, ...patch, id: 'work' + i, idempotencyKey: 'scheduled:' + i } })
  }
  await h.prisma.outreachBatch.create({ data: { ...mine, id: 'batch', name: 'Sequence', state: 'SCHEDULED', scheduledAt: new Date(now.getTime() + 10000) } })
  const result = await getToday(actor, ['brand1'], now)
  assert.equal(result.firstVisit, false)
  assert.equal(result.delayed, 1)
  assert.deepEqual(result.upcoming.map(item => item.id), ['batch', 'work5'])
})
