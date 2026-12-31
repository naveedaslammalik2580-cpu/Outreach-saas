/**
 * Dashboard metrics: batched reads must not change the numbers.
 *
 * Exercise the reported figures independently of how the queries are grouped.
 *
 * The admin tests supply explicit per-user counts. Only the real database
 * suite in tests/db/metrics.test.ts verifies Prisma's relation counts.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { createHarness } from './helpers/service-harness'

type MetricsModule = typeof import('@/lib/db/metrics')

const WS = 'ws-metrics'
const BRAND_A = 'brand-a'
const BRAND_B = 'brand-b'
const MEMBER = 'member-1'

/** A database shaped so every metric has a distinguishable, non-zero value. */
function wire() {
  const h = createHarness()

  h.prisma.user.rows.push(
    { id: MEMBER, email: 'm@example.invalid', name: 'Member', role: 'USER', workspaceId: WS, passwordHash: 'x' },
    { id: 'admin-1', email: 'a@example.invalid', name: 'Admin', role: 'ADMIN', workspaceId: WS, passwordHash: 'x' },
  )

  // Leads across two stages and two brands, one owned by somebody else.
  h.prisma.lead.rows.push(
    { id: 'l1', workspaceId: WS, brandId: BRAND_A, ownerId: MEMBER, stage: 'NEW' },
    { id: 'l2', workspaceId: WS, brandId: BRAND_A, ownerId: MEMBER, stage: 'CONTACTED' },
    { id: 'l3', workspaceId: WS, brandId: BRAND_B, ownerId: MEMBER, stage: 'NEW' },
    { id: 'l4', workspaceId: WS, brandId: BRAND_A, ownerId: 'other', stage: 'NEW' },
  )

  // Email logs with distinct engagement markers, so each rate is different.
  const log = (
    id: string,
    brandId: string,
    sentById: string,
    campaignId: string | null,
    extra: Record<string, unknown> = {},
  ) => ({
    id,
    workspaceId: WS,
    brandId,
    sentById,
    campaignId,
    leadId: 'l1',
    status: 'SENT',
    outcome: 'ACCEPTED',
    source: 'MANUAL',
    openedAt: null,
    repliedAt: null,
    clickedAt: null,
    bouncedAt: null,
    ...extra,
  })

  h.prisma.emailLog.rows.push(
    log('e1', BRAND_A, MEMBER, 'c1', { openedAt: new Date() }),
    log('e2', BRAND_A, MEMBER, 'c1', { repliedAt: new Date() }),
    log('e3', BRAND_A, MEMBER, 'c2', { clickedAt: new Date() }),
    log('e4', BRAND_A, 'other', 'c2', { bouncedAt: new Date() }),
    log('e5', BRAND_B, MEMBER, null),
    // A failed send must be excluded from "sent".
    { ...log('e6', BRAND_A, MEMBER, 'c1'), status: 'FAILED', outcome: 'FAILED' },
  )

  h.prisma.workspace.rows.push({ id: WS, name: 'W', timezone: 'UTC' })
  // One lead has replied (the member's l1).
  h.prisma.leadReply.rows.push({ id: 'r1', workspaceId: WS, brandId: BRAND_A, leadId: 'l1', source: 'PROVIDER', providerMessageId: 'p1' })

  h.prisma.campaign.rows.push(
    { id: 'c1', name: 'Campaign One', workspaceId: WS, brandId: BRAND_A, ownerId: MEMBER },
    { id: 'c2', name: 'Campaign Two', workspaceId: WS, brandId: BRAND_A, ownerId: MEMBER },
  )

  h.prisma.senderAccount.rows.push({
    id: 's1', workspaceId: WS, brandId: BRAND_A, ownerId: MEMBER,
    email: 's@example.invalid', warmupStatus: 'COLD', dailySent: 2, dailyLimit: 50,
  })

  // One follow-up overdue since yesterday, one due later today.
  const yesterday = new Date(Date.now() - 36 * 60 * 60 * 1000)
  const soon = new Date(Date.now() - 60 * 1000)
  h.prisma.followUp.rows.push(
    { id: 'f1', brandId: BRAND_A, userId: MEMBER, leadId: 'l1', done: false, scheduledAt: yesterday },
    { id: 'f2', brandId: BRAND_A, userId: MEMBER, leadId: 'l2', done: false, scheduledAt: soon },
    // Completed work is never counted.
    { id: 'f3', brandId: BRAND_A, userId: MEMBER, leadId: 'l2', done: true, scheduledAt: yesterday },
  )

  return { h, metrics: h.load<MetricsModule>('lib/db/metrics.js') }
}

test('overview skips redundant counts and mailbox reads while the full API keeps mailbox stats', async () => {
  const { h, metrics } = wire()
  h.prisma.lead.count = async () => assert.fail('stage groups already count leads')
  h.prisma.user.count = async () => assert.fail('the user query already covers the workspace')
  h.prisma.user.findMany = async (args) => {
    assert.deepEqual(args?.['where'], { workspaceId: WS })
    return [
      { id: MEMBER, name: 'Member', _count: { emailLogs: 4 } },
      { id: 'admin', name: 'Administrator', _count: { emailLogs: 0 } },
    ]
  }
  let mailboxReads = 0
  h.prisma.senderAccount.findMany = async (args) => {
    mailboxReads++
    assert.deepEqual(args?.['where'], { workspaceId: WS, brandId: { in: [BRAND_A] } })
    return [{ id: 'a', email: 'a@example.invalid', warmupStatus: 'COLD', dailySent: 2, dailyLimit: 10 }]
  }
  const summary = await metrics.getAdminOverview(WS, [BRAND_A])
  assert.equal(summary.totalUsers, 2)
  assert.equal(summary.totalLeads, 3)
  assert.equal(summary.topPerformer?.userId, MEMBER)
  assert.equal(mailboxReads, 0)
  assert.ok(!('senderAccountStats' in summary))
  const { senderAccountStats, ...full } = await metrics.getAdminMetrics(WS, [BRAND_A])
  assert.deepEqual(full, summary)
  assert.equal(senderAccountStats[0]?.accountId, 'a')
  assert.equal(mailboxReads, 1)
  const member = await metrics.getUserMetrics(MEMBER, WS, [BRAND_A])
  assert.equal(member.totalLeads, 2)
})

test('dashboard tasks follow current lead ownership after reassignment', async () => {
  const { h, metrics } = wire()
  const scheduledAt = new Date(Date.now() - 3 * 86_400_000)
  h.prisma.followUp.rows = [
    { id: 'assigned', brandId: BRAND_A, userId: 'other', leadId: 'l1', done: false, scheduledAt },
    { id: 'moved', brandId: BRAND_A, userId: MEMBER, leadId: 'l4', done: false, scheduledAt },
    { id: 'moved2', brandId: BRAND_A, userId: MEMBER, leadId: 'l4', done: false, scheduledAt },
  ]
  const member = await metrics.getUserMetrics(MEMBER, WS, [BRAND_A])
  assert.equal(member.followUpsDue, 1)
  assert.equal(member.followUpsOverdue, 1)
  const newOwner = await metrics.getUserMetrics('other', WS, [BRAND_A])
  assert.equal(newOwner.followUpsDue, 2)
  assert.equal(newOwner.followUpsOverdue, 2)
})

test('getUserMetrics returns the same figures from one batched read', async () => {
  const { metrics } = wire()
  const m = await metrics.getUserMetrics(MEMBER, WS, [BRAND_A, BRAND_B])

  // Owned by this member, in scope: l1, l2, l3. Not l4.
  assert.equal(m.totalLeads, 3)
  // Sent by this member in scope, excluding the FAILED row: e1, e2, e3, e5.
  assert.equal(m.totalEmailsSent, 4)
  assert.equal(m.leadsPerStage.NEW, 2)
  assert.equal(m.leadsPerStage.CONTACTED, 1)
  assert.equal(m.leadsPerStage.CLOSED, 0)
  // One opened of four sent.
  assert.equal(Math.round(m.openRate), 25)
  assert.equal(Math.round(m.replyRate), 25)
  assert.equal(Math.round(m.clickRate), 25)
  assert.equal(m.followUpsDue, 2)
  // Only f1 is from before today. This used to compare against now, which made
  // overdue equal to due (2) for every member.
  assert.equal(m.followUpsOverdue, 1)
})

test('brand scope still narrows a member’s figures', async () => {
  const { metrics } = wire()
  const only = await metrics.getUserMetrics(MEMBER, WS, [BRAND_B])

  // Just l3, and just e5 — the batching must not widen scope.
  assert.equal(only.totalLeads, 1)
  assert.equal(only.totalEmailsSent, 1)
  assert.equal(only.leadsPerStage.NEW, 1)
  assert.equal(only.leadsPerStage.CONTACTED, 0)
})

test('followUpWindows never mutates its input and keeps the cutoffs ordered', async () => {
  const { metrics } = wire()
  const { followUpWindows } = metrics

  const now = new Date('2026-09-13T14:35:20.123Z')
  const before = now.getTime()
  const { due, overdue } = followUpWindows(now)

  // The exact bug being guarded: `setHours` on the caller's Date mutated it, so
  // the "due" comparison silently became midnight once the calls were batched.
  assert.equal(now.getTime(), before, 'followUpWindows mutated the Date it was given')

  assert.equal(due.getTime(), before, 'due should be the instant passed in')
  assert.ok(overdue.getTime() <= due.getTime(), 'overdue must not be after due')

  // Overdue is local midnight of the same day.
  assert.equal(overdue.getHours(), 0)
  assert.equal(overdue.getMinutes(), 0)
  assert.equal(overdue.getSeconds(), 0)
  assert.equal(overdue.getMilliseconds(), 0)
  assert.equal(overdue.getDate(), new Date(before).getDate())

  // Two calls with the same instant agree, so the result does not drift.
  const again = followUpWindows(new Date(before))
  assert.equal(again.due.getTime(), due.getTime())
  assert.equal(again.overdue.getTime(), overdue.getTime())
})

test('followUpWindows returns distinct Date objects, not aliases', async () => {
  const { metrics } = wire()
  const now = new Date('2026-09-13T09:00:00.000Z')
  const { due, overdue } = metrics.followUpWindows(now)

  // Aliasing would let a later mutation of one silently change the other.
  assert.notEqual(due, overdue)
  assert.notEqual(due, now)
  overdue.setFullYear(1999)
  assert.notEqual(due.getFullYear(), 1999, 'due and overdue share a Date instance')
})

test('the fake database refuses relation filters instead of ignoring them', async () => {
  // Found while optimising brand access: the matcher skips any `where` key it
  // does not understand, so a relation filter silently widened the result and a
  // test asserting "this member sees one brand" passed while the query returned
  // every brand. It now throws.
  const h = createHarness()
  h.prisma.brand.rows.push({ id: 'b1', workspaceId: WS, name: 'B1', slug: 'b1', status: 'ACTIVE' })

  await assert.rejects(
    () =>
      h.prisma.brand.findMany({
        where: { workspaceId: WS, memberships: { some: { userId: MEMBER } } },
      }) as Promise<unknown>,
    /relation filter, which this fake cannot evaluate/,
  )
})
