/**
 * The team performance table from grouped queries.
 *
 * `performanceForWorkspace` used to run `performanceForUser` — twelve queries —
 * once per member, so the page cost grew with team size (measured: 39 queries,
 * ~1.4 s for three users). It now groups the same filters by user. These tests
 * hold the grouped result to exactly what the per-user function returns.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { createHarness, type Harness } from './helpers/service-harness'

type Perf = typeof import('@/lib/server/performance')

async function seed(): Promise<Harness> {
  const h = createHarness()
  const p = h.prisma
  await p.workspace.create({ data: { id: 'ws1', name: 'W', timezone: 'UTC', emailProvider: 'auto' } })
  await p.workspace.create({ data: { id: 'ws2', name: 'Other', timezone: 'UTC', emailProvider: 'auto' } })
  for (const b of ['b1', 'b2']) await p.brand.create({ data: { id: b, workspaceId: 'ws1', name: b, slug: b } })
  const users: Array<[string, string, string]> = [['u1', 'Ann', 'ADMIN'], ['u2', 'Bo', 'USER'], ['u3', 'Cy', 'USER']]
  for (const [id, name, role] of users) {
    await p.user.create({ data: { id, name, email: `${id}@example.invalid`, role, workspaceId: 'ws1' } })
  }
  await p.user.create({ data: { id: 'x1', name: 'Outsider', email: 'x1@example.invalid', role: 'USER', workspaceId: 'ws2' } })

  let n = 0
  const lead = async (owner: string, brand: string) => {
    const id = `lead${++n}`
    await p.lead.create({ data: { id, workspaceId: 'ws1', brandId: brand, ownerId: owner, firstName: 'L', lastName: id, email: `${id}@x.invalid`, normalizedEmail: `${id}@x.invalid`, company: 'A' } })
    return id
  }
  const log = (sentById: string, leadId: string, brandId: string, o: Record<string, unknown> = {}) =>
    p.emailLog.create({ data: {
      id: `log${++n}`, workspaceId: 'ws1', brandId, leadId, sentById, ownerId: sentById, to: 'x', subject: 's', body: 'b',
      status: 'SENT', outcome: 'ACCEPTED', source: 'MANUAL', openedAt: null, bouncedAt: null, repliedAt: null,
      campaignId: null, batchId: null, createdAt: new Date('2026-09-10T10:00:00Z'), ...o,
    } })

  const a1 = await lead('u1', 'b1'); const a2 = await lead('u1', 'b2'); const a3 = await lead('u1', 'b1')
  const b1 = await lead('u2', 'b1'); const b2 = await lead('u2', 'b1')
  await lead('u3', 'b2')

  await log('u1', a1, 'b1', { openedAt: new Date(), clickedAt: new Date() })
  await log('u1', a1, 'b1', { repliedAt: new Date() })          // same lead twice
  await log('u1', a1, 'b1', { repliedAt: new Date() })          // two reply messages, one lead
  await log('u1', a2, 'b2', { bouncedAt: new Date() })   // a2's only mail bounced: not contacted
  await log('u1', a3, 'b1', { outcome: 'FAILED', status: 'FAILED' })
  await log('u1', a3, 'b1', { source: 'TRANSACTIONAL' })         // never counted
  await log('u1', a3, 'b1', { campaignId: 'c1', createdAt: new Date('2026-09-01T00:00:00Z') })
  await log('u2', b1, 'b1', { openedAt: new Date(), repliedAt: new Date() })
  await log('u2', b2, 'b1', { outcome: 'UNCERTAIN', status: 'FAILED' })
  await log('u2', b2, 'b1', { batchId: 'bat1' })

  await p.followUp.create({ data: { id: 'f1', leadId: a1, brandId: 'b1', userId: 'u1', scheduledAt: new Date(), done: false } })
  await p.followUp.create({ data: { id: 'f2', leadId: a2, brandId: 'b2', userId: 'u1', scheduledAt: new Date(), done: true } })
  await p.followUp.create({ data: { id: 'f3', leadId: b1, brandId: 'b1', userId: 'u2', scheduledAt: new Date(), done: false } })
  for (const [id, owner, brand, state] of [['bat1', 'u2', 'b1', 'SENDING'], ['bat2', 'u2', 'b1', 'DRAFT'], ['bat3', 'u1', 'b2', 'APPROVED']] as const) {
    await p.outreachBatch.create({ data: { id, workspaceId: 'ws1', brandId: brand, ownerId: owner, createdById: owner, name: id, state } })
  }
  for (const [id, owner, brand, status] of [['c1', 'u1', 'b1', 'ACTIVE'], ['c2', 'u1', 'b2', 'PAUSED'], ['c3', 'u3', 'b2', 'ACTIVE']] as const) {
    await p.campaign.create({ data: { id, workspaceId: 'ws1', brandId: brand, ownerId: owner, name: id, subject: 's', body: 'b', status } })
  }
  return h
}

/** Per-user reference rows, excluding the one figure the fake cannot evaluate. */
async function reference(perf: Perf, filters: Parameters<Perf['performanceForWorkspace']>[1]) {
  const out = []
  for (const [id, name, role] of [['u1', 'Ann', 'ADMIN'], ['u2', 'Bo', 'USER'], ['u3', 'Cy', 'USER']]) {
    const row = await perf.performanceForUser('ws1', { id: id!, name: name!, email: `${id}@example.invalid`, role: role! }, filters)
    out.push({ ...row, manualReplyRecords: 'n/a' })
  }
  return out
}

const FILTER_CASES: Array<[string, NonNullable<Parameters<Perf['performanceForWorkspace']>[1]>]> = [
  ['no filters', {}],
  ['one brand', { brandIds: ['b1'] }],
  ['a campaign', { campaignId: 'c1' }],
  ['a batch', { batchId: 'bat1' }],
  ['a date range', { from: new Date('2026-09-05T00:00:00Z'), to: new Date('2026-09-30T00:00:00Z') }],
]
for (const [label, filters] of FILTER_CASES) {
  test(`grouped performance equals the per-user rows — ${label}`, async () => {
    const h = await seed()
    const perf = h.load<Perf>('lib/server/performance.js')
    const grouped = (await perf.performanceForWorkspace('ws1', filters)).map((r) => ({ ...r, manualReplyRecords: 'n/a' }))
    assert.deepEqual(grouped, await reference(perf, filters))
  })
}

test('the fixture exercises every figure, so parity is not trivially all zeros', async () => {
  const h = await seed()
  const rows = await h.load<Perf>('lib/server/performance.js').performanceForWorkspace('ws1')
  const u1 = rows.find((r) => r.userId === 'u1')!
  assert.deepEqual(
    { leadsOwned: u1.leadsOwned, attempted: u1.emailsAttempted, accepted: u1.emailsAccepted, contacted: u1.uniqueLeadsContacted,
      opened: u1.opened, clicked: u1.clicked, bounced: u1.bounced, failed: u1.failed, leadsReplied: u1.leadsReplied, replyMessages: u1.replyMessages,
      followUps: u1.pendingFollowUps, batches: u1.activeBatches, campaigns: u1.activeCampaigns },
    // contacted is 2, not 3: a2's only accepted mail bounced, so a2 was
    // never delivered to and is outside the contacted/reply cohort.
    { leadsOwned: 3, attempted: 6, accepted: 5, contacted: 2, opened: 1, clicked: 1, bounced: 1, failed: 1, leadsReplied: 1, replyMessages: 2,
      followUps: 1, batches: 1, campaigns: 1 },
  )
  assert.equal(rows.find((r) => r.userId === 'u2')!.activeBatches, 1)
  assert.ok(!rows.some((r) => r.userId === 'x1'), 'another workspace’s user appeared')
})

test('manual reply records are attributed to the lead’s owner', async () => {
  const h = await seed()
  const p = h.prisma
  for (const [id, leadId] of [['r1', 'lead1'], ['r2', 'lead1'], ['r3', 'lead4']]) {
    await p.leadReply.create({ data: { id, workspaceId: 'ws1', brandId: 'b1', leadId, fromEmail: 'x', bodyText: 't', receivedAt: new Date(), source: 'MANUAL', providerMessageId: `manual-${id}` } })
  }
  await p.leadReply.create({ data: { id: 'r4', workspaceId: 'ws1', brandId: 'b1', leadId: 'lead4', fromEmail: 'x', bodyText: 't', receivedAt: new Date(), source: 'PROVIDER', providerMessageId: 'prov-r4' } })
  const rows = await h.load<Perf>('lib/server/performance.js').performanceForWorkspace('ws1')
  const by = Object.fromEntries(rows.map((r) => [r.userId, r.manualReplyRecords]))
  assert.deepEqual(by, { u1: 2, u2: 1, u3: 0 })
})

test('grouping uses a fixed number of queries, not a set per user', async () => {
  const h = await seed()
  const perf = h.load<Perf>('lib/server/performance.js')
  let calls = 0
  for (const model of ['user', 'lead', 'emailLog', 'followUp', 'outreachBatch', 'campaign', 'leadReply', 'mailboxConnection'] as const) {
    const delegate = h.prisma[model] as unknown as Record<string, (...a: unknown[]) => unknown>
    for (const method of ['findMany', 'count', 'groupBy']) {
      const original = delegate[method]
      if (typeof original !== 'function') continue
      delegate[method] = (...args: unknown[]) => { calls++; return original.apply(delegate, args) }
    }
  }
  await perf.performanceForWorkspace('ws1')
  // Outcome-split groupBy replaced five separate counts (2026-12-16 speed
  // pass); provider breakdown, clicked and mailbox status added three more
  // grouped reads. Still fixed, whatever the team size.
  assert.ok(calls <= 13, `expected a fixed query count, got ${calls}`)
})
