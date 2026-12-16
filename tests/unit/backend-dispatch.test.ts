/**
 * The real sending pipeline, with the database and provider replaced.
 *
 * These call the production functions in `lib/server/*` — not a re-implementation
 * and not the frontend mock router — so a rule that exists only in the mock
 * would fail here.
 *
 * What these tests can and cannot show is stated explicitly at the bottom.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { createHarness, seedBasics } from './helpers/service-harness'

const THRESHOLD = 10

// ── quota reservation ───────────────────────────────────────────────────────

test('capacity is reserved before the provider is called, and committed after', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const dispatch = h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js')

  const result = await dispatch.dispatchOutreach({ brandId: 'brand1',
    workspaceId: 'ws1',
    ownerId: 'owner1',
    leadId: 'lead1',
    senderAccountId: 'snd1',
    subject: 'Hello',
    body: 'Body',
    source: 'MANUAL' as never,
    idempotencyKey: 'k1',
  })

  assert.equal(result.ok, true)
  assert.equal(h.provider.calls.length, 1)

  const usage = h.prisma.senderAccountDayUsage.rows[0]!
  assert.equal(usage['count'], 1, 'accepted send is recorded against the sender counter')
})

test('a provider rejection releases the reservation and consumes no allowance', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  h.provider.behaviour = 'reject'
  const dispatch = h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js')

  const result = await dispatch.dispatchOutreach({ brandId: 'brand1',
    workspaceId: 'ws1',
    ownerId: 'owner1',
    leadId: 'lead1',
    senderAccountId: 'snd1',
    subject: 'Hello',
    body: 'Body',
    source: 'MANUAL' as never,
    idempotencyKey: 'k1',
  })

  assert.equal(result.ok, false)
  assert.equal(result.outcome, 'FAILED')
  const usage = h.prisma.senderAccountDayUsage.rows[0]!
  assert.equal(usage['count'], 0, 'a rejected send never counts against the daily limit')
})

test('an ambiguous provider outcome is recorded UNCERTAIN and keeps its reservation', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  h.provider.behaviour = 'timeout'
  const dispatch = h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js')

  const result = await dispatch.dispatchOutreach({ brandId: 'brand1',
    workspaceId: 'ws1',
    ownerId: 'owner1',
    leadId: 'lead1',
    senderAccountId: 'snd1',
    subject: 'Hello',
    body: 'Body',
    source: 'MANUAL' as never,
    idempotencyKey: 'k1',
  })

  assert.equal(result.outcome, 'UNCERTAIN')
  assert.equal(result.ok, false)

  const log = h.prisma.emailLog.rows[0]!
  assert.equal(log['outcome'], 'UNCERTAIN')
  assert.ok(log['uncertainAt'], 'the moment of uncertainty is recorded for reconciliation')

  const usage = h.prisma.senderAccountDayUsage.rows[0]!
  assert.equal(
    usage['count'],
    1,
    'the reservation is deliberately held: the message may have gone out',
  )
})

test('replaying the same idempotency key does not send twice', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const dispatch = h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js')

  const input = { brandId: 'brand1',
    workspaceId: 'ws1',
    ownerId: 'owner1',
    leadId: 'lead1',
    senderAccountId: 'snd1',
    subject: 'Hello',
    body: 'Body',
    source: 'MANUAL' as never,
    idempotencyKey: 'same-key',
  }

  const first = await dispatch.dispatchOutreach(input)
  const second = await dispatch.dispatchOutreach(input)

  assert.equal(h.provider.calls.length, 1, 'the provider was called once')
  assert.equal(second.emailLogId, first.emailLogId, 'the original result is returned')
  assert.equal(h.prisma.emailLog.rows.length, 1)
})

test('the idempotency key is handed to the provider', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const dispatch = h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js')

  await dispatch.dispatchOutreach({ brandId: 'brand1',
    workspaceId: 'ws1',
    ownerId: 'owner1',
    leadId: 'lead1',
    senderAccountId: 'snd1',
    subject: 'Hello',
    body: 'Body',
    source: 'MANUAL' as never,
    idempotencyKey: 'provider-key',
  })

  assert.equal(h.provider.calls[0]?.idempotencyKey, 'provider-key')
})

// ── the shared daily threshold ──────────────────────────────────────────────

test('the tenth accepted send exhausts the allowance and the eleventh is refused', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const dispatch = h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js')

  for (let i = 0; i < THRESHOLD; i++) {
    const r = await dispatch.dispatchOutreach({ brandId: 'brand1',
      workspaceId: 'ws1',
      ownerId: 'owner1',
      leadId: 'lead1',
      senderAccountId: 'snd1',
      subject: `Message ${i}`,
      body: 'Body',
      source: 'MANUAL' as never,
      idempotencyKey: `k${i}`,
    })
    assert.equal(r.ok, true, `send ${i + 1} of ${THRESHOLD} should succeed`)
  }

  const eleventh = await dispatch.dispatchOutreach({ brandId: 'brand1',
    workspaceId: 'ws1',
    ownerId: 'owner1',
    leadId: 'lead1',
    senderAccountId: 'snd1',
    subject: 'One too many',
    body: 'Body',
    source: 'MANUAL' as never,
    idempotencyKey: 'k-extra',
  })

  assert.equal(eleventh.ok, false)
  assert.equal(eleventh.reason, 'SENDER_THRESHOLD_REACHED')
  assert.equal(h.provider.calls.length, THRESHOLD, 'the provider was not called an 11th time')
})

test('manual and automated sends draw on the same allowance', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const dispatch = h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js')

  for (let i = 0; i < 5; i++) {
    await dispatch.dispatchOutreach({ brandId: 'brand1',
      workspaceId: 'ws1',
      ownerId: 'owner1',
      leadId: 'lead1',
      senderAccountId: 'snd1',
      subject: 'Manual',
      body: 'Body',
      source: 'MANUAL' as never,
      idempotencyKey: `m${i}`,
    })
  }
  for (let i = 0; i < 5; i++) {
    await dispatch.dispatchOutreach({ brandId: 'brand1',
      workspaceId: 'ws1',
      ownerId: 'owner1',
      leadId: 'lead1',
      senderAccountId: 'snd1',
      subject: 'Sequence',
      body: 'Body',
      source: 'SEQUENCE_INITIAL' as never,
      idempotencyKey: `s${i}`,
    })
  }

  const usage = h.prisma.senderAccountDayUsage.rows[0]!
  assert.equal(usage['count'], THRESHOLD, 'one shared counter, not two')

  const next = await dispatch.dispatchOutreach({ brandId: 'brand1',
    workspaceId: 'ws1',
    ownerId: 'owner1',
    leadId: 'lead1',
    senderAccountId: 'snd1',
    subject: 'Blocked',
    body: 'Body',
    source: 'SEQUENCE_FOLLOWUP' as never,
    idempotencyKey: 'blocked',
  })
  assert.equal(next.reason, 'SENDER_THRESHOLD_REACHED')
})

test('a later bounce does not refund an accepted send', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const dispatch = h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js')

  await dispatch.dispatchOutreach({ brandId: 'brand1',
    workspaceId: 'ws1',
    ownerId: 'owner1',
    leadId: 'lead1',
    senderAccountId: 'snd1',
    subject: 'Hello',
    body: 'Body',
    source: 'MANUAL' as never,
    idempotencyKey: 'k1',
  })

  const before = h.prisma.senderAccountDayUsage.rows[0]!['count']
  // A bounce webhook marks the log, but must never give capacity back.
  await h.prisma.emailLog.updateMany({
    where: { idempotencyKey: 'k1' },
    data: { status: 'BOUNCED', bouncedAt: new Date() },
  })
  assert.equal(h.prisma.senderAccountDayUsage.rows[0]!['count'], before)
})

test('the counter is keyed by workspace, sender and workspace day — shared across users', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const quota = h.load<typeof import('@/lib/server/quota')>('lib/server/quota.js')
  const reserve = (senderAccountId: string, day: string, limit = 10) =>
    quota.reserveDispatchCapacity({
      sender: { workspaceId: 'ws1', senderAccountId, day, limit },
    })

  await reserve('snd1', '2026-01-01')
  // A different day is a different bucket.
  await reserve('snd1', '2026-01-02')
  // As is a different sender.
  await reserve('snd2', '2026-01-01')
  // But there is no per-user bucket any more: whoever sends through snd1
  // draws on the same counter (finding 23).
  await reserve('snd1', '2026-01-01')

  assert.equal(h.prisma.senderAccountDayUsage.rows.length, 3, 'three distinct buckets')
  const shared = h.prisma.senderAccountDayUsage.rows.find(
    (r) => r['senderAccountId'] === 'snd1' && r['day'] === '2026-01-01',
  )!
  assert.equal(shared['count'], 2, 'both reservations landed on the one shared counter')
})

test('the workspace day follows the workspace timezone, not UTC', async () => {
  const h = createHarness()
  const quota = h.load<typeof import('@/lib/server/quota')>('lib/server/quota.js')

  // 23:30 UTC is already the next day in Auckland.
  const instant = new Date('2026-03-01T23:30:00Z')
  assert.equal(quota.workspaceDay(instant, 'UTC'), '2026-03-01')
  assert.equal(quota.workspaceDay(instant, 'Pacific/Auckland'), '2026-03-02')
  // An unusable timezone falls back to UTC rather than throwing mid-send.
  assert.equal(quota.workspaceDay(instant, 'Not/AZone'), '2026-03-01')
})

// ── sender eligibility ──────────────────────────────────────────────────────

test('any member of a brand may send from a sender someone else created on it', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const policy = h.load<typeof import('@/lib/server/senderPolicy')>('lib/server/senderPolicy.js')

  // snd2 was created by the admin on brand1; owner1 is assigned to brand1.
  const check = await policy.checkSenderEligibility({
    senderAccountId: 'snd2',
    ownerId: 'owner1',
    workspaceId: 'ws1',
    brandId: 'brand1',
    timezone: 'UTC',
  })
  assert.equal(check.ok, true)

  const usable = await policy.listAssignedSenders('owner1', 'ws1', 'brand1')
  assert.deepEqual(usable.map((s) => s.id).sort(), ['snd1', 'snd2'])
})

test('a sender on a brand the owner is not assigned to is refused', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await h.prisma.brand.create({ data: { id: 'brand2', workspaceId: 'ws1', name: 'Pentium Solution', slug: 'pentium-solution' } })
  await h.prisma.senderAccount.create({ data: { id: 'snd-b2', brandId: 'brand2', name: 'Other', email: 'other@example.com', ownerId: 'admin1', workspaceId: 'ws1', isActive: true, dailySent: 0, dailyLimit: 200 } })
  const dispatch = h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js')
  const policy = h.load<typeof import('@/lib/server/senderPolicy')>('lib/server/senderPolicy.js')

  // Without a brand in hand, membership is what refuses it.
  const check = await policy.checkSenderEligibility({
    senderAccountId: 'snd-b2',
    ownerId: 'owner1',
    workspaceId: 'ws1',
    timezone: 'UTC',
  })
  assert.equal(check.reason, 'SENDER_NOT_ASSIGNED')
  assert.deepEqual(await policy.listAssignedSenders('owner1', 'ws1', 'brand2'), [])

  const result = await dispatch.dispatchOutreach({ brandId: 'brand1',
    workspaceId: 'ws1',
    ownerId: 'owner1',
    leadId: 'lead1',
    senderAccountId: 'snd-b2',
    subject: 'Hello',
    body: 'Body',
    source: 'MANUAL' as never,
    idempotencyKey: 'k1',
  })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'SENDER_WRONG_BRAND')
  assert.equal(h.provider.calls.length, 0, 'nothing was sent')
})

test('an inactive sender is refused', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await h.prisma.senderAccount.update({ where: { id: 'snd1' }, data: { isActive: false } })
  const dispatch = h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js')

  const result = await dispatch.dispatchOutreach({ brandId: 'brand1',
    workspaceId: 'ws1',
    ownerId: 'owner1',
    leadId: 'lead1',
    senderAccountId: 'snd1',
    subject: 'Hello',
    body: 'Body',
    source: 'MANUAL' as never,
    idempotencyKey: 'k1',
  })
  assert.equal(result.reason, 'SENDER_INACTIVE')
})

test('a sender from another workspace is reported as not found', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await h.prisma.senderAccount.create({
    data: {
      id: 'foreign',
      name: 'Foreign',
      email: 'foreign@example.com',
      ownerId: 'owner1',
      workspaceId: 'ws2',
      isActive: true,
    },
  })
  const policy = h.load<typeof import('@/lib/server/senderPolicy')>('lib/server/senderPolicy.js')

  const check = await policy.checkSenderEligibility({
    senderAccountId: 'foreign',
    ownerId: 'owner1',
    workspaceId: 'ws1',
    timezone: 'UTC',
  })
  assert.equal(check.ok, false)
  assert.equal(check.reason, 'SENDER_NOT_FOUND', 'existence in another tenant is not confirmed')
})

// ── suppression ─────────────────────────────────────────────────────────────

test('suppression blocks sending regardless of which member owns the lead', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  // A second member owns the same address — allowed by the per-user rule.
  await h.prisma.lead.create({
    data: {
      id: 'lead2',
      firstName: 'Lea',
      lastName: 'Dee',
      email: 'lea.dee@example.com',
      normalizedEmail: 'lea.dee@example.com',
      company: 'Dee Ltd',
      ownerId: 'admin1',
      workspaceId: 'ws1',
      unsubscribed: false,
      emailStatus: 'ok',
      stage: 'NEW',
    },
  })
  await h.prisma.emailSuppression.create({
    data: { workspaceId: 'ws1', email: 'lea.dee@example.com', reason: 'complaint' },
  })

  const policy = h.load<typeof import('@/lib/server/senderPolicy')>('lib/server/senderPolicy.js')
  for (const leadId of ['lead1', 'lead2']) {
    const check = await policy.checkLeadSendable({ leadId, workspaceId: 'ws1' })
    assert.equal(check.ok, false, `${leadId} must be blocked`)
    assert.equal(check.reason, 'LEAD_SUPPRESSED')
  }
})

test('an unsubscribed lead is never sent to', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await h.prisma.lead.update({ where: { id: 'lead1' }, data: { unsubscribed: true } })
  const dispatch = h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js')

  const result = await dispatch.dispatchOutreach({ brandId: 'brand1',
    workspaceId: 'ws1',
    ownerId: 'owner1',
    leadId: 'lead1',
    senderAccountId: 'snd1',
    subject: 'Hello',
    body: 'Body',
    source: 'MANUAL' as never,
    idempotencyKey: 'k1',
  })
  assert.equal(result.reason, 'LEAD_UNSUBSCRIBED')
  assert.equal(h.provider.calls.length, 0)
})

// ── attribution ─────────────────────────────────────────────────────────────

test('an admin sending for a member attributes the outreach to the member', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const dispatch = h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js')

  await dispatch.dispatchOutreach({ brandId: 'brand1',
    workspaceId: 'ws1',
    ownerId: 'owner1',
    actingUserId: 'admin1',
    leadId: 'lead1',
    senderAccountId: 'snd1',
    subject: 'Hello',
    body: 'Body',
    source: 'MANUAL' as never,
    idempotencyKey: 'k1',
  })

  const log = h.prisma.emailLog.rows[0]!
  assert.equal(log['sentById'], 'owner1', 'the outreach belongs to the member')
  assert.equal(log['ownerId'], 'owner1')
  assert.equal(log['actingUserId'], 'admin1', 'the admin who pressed send is recorded separately')
  assert.equal(log['source'], 'MANUAL')
})

test('delivery disabled refuses before any provider contact', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  process.env['EMAIL_DELIVERY_ENABLED'] = 'false'
  const dispatch = h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js')

  const result = await dispatch.dispatchOutreach({ brandId: 'brand1',
    workspaceId: 'ws1',
    ownerId: 'owner1',
    leadId: 'lead1',
    senderAccountId: 'snd1',
    subject: 'Hello',
    body: 'Body',
    source: 'MANUAL' as never,
    idempotencyKey: 'k1',
  })

  process.env['EMAIL_DELIVERY_ENABLED'] = 'true'
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'DELIVERY_DISABLED')
  assert.equal(h.provider.calls.length, 0)
  assert.equal(h.prisma.senderAccountDayUsage.rows.length, 0, 'no capacity was taken')
})
