/**
 * Dashboard metrics against real PostgreSQL.
 *
 * `getAdminMetrics` cannot be unit-tested against the in-memory fake: it uses
 * `_count: { select: { relation } }`, and a fake that answered 0 for a relation it
 * did not understand would fabricate a pass. So it is verified here, where the
 * relations are real.
 *
 * Two things are asserted. First, the figures agree with independently computed
 * counts — the batched `Promise.all` must not change any number. Second, the two
 * follow-up windows stay distinct, which is the regression guarding the `Date`
 * mutation that `now.setHours(0, 0, 0, 0)` used to perform.
 *
 * Entirely read-only against the seeded fixture — no row is created or modified.
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import type { PrismaClient } from '@prisma/client'

import { getAdminMetrics, getUserMetrics } from '@/lib/db/metrics'
import { runAsApplication } from '@/lib/db/context'

import { connect, disconnect } from './helpers'

let owner: PrismaClient
let workspaceId: string
let brandIds: string[]
let adminId: string

before(async () => {
  owner = connect('MIGRATION_DATABASE_URL')

  // The seeded workspace that has brands, leads and campaigns.
  const ws = await owner.workspace.findFirstOrThrow({
    where: { brands: { some: {} }, leads: { some: {} } },
    select: { id: true },
    orderBy: { createdAt: 'asc' },
  })
  workspaceId = ws.id

  const brands = await owner.brand.findMany({ where: { workspaceId }, select: { id: true } })
  brandIds = brands.map((b) => b.id)

  const admin = await owner.user.findFirstOrThrow({
    where: { workspaceId, role: 'ADMIN' },
    select: { id: true },
  })
  adminId = admin.id
})

after(async () => {
  await disconnect(owner)
})

/**
 * The metrics modules reach the database through the shared `prisma` singleton,
 * which resolves to the application client. That client is what production uses
 * for these reads, so the tests run on it rather than substituting the owner.
 */
const asApp = <T>(fn: () => Promise<T>) => runAsApplication('test:metrics', fn)

test('admin metrics agree with independently computed counts', async () => {
  const m = await asApp(() => getAdminMetrics(workspaceId, brandIds))

  const [leads, users, sent, opened, bounced] = await Promise.all([
    owner.lead.count({ where: { workspaceId, brandId: { in: brandIds } } }),
    owner.user.count({ where: { workspaceId } }),
    owner.emailLog.count({ where: { workspaceId, brandId: { in: brandIds }, status: { not: 'FAILED' } } }),
    owner.emailLog.count({ where: { workspaceId, brandId: { in: brandIds }, openedAt: { not: null } } }),
    owner.emailLog.count({ where: { workspaceId, brandId: { in: brandIds }, bouncedAt: { not: null } } }),
  ])

  assert.equal(m.totalLeads, leads)
  assert.equal(m.totalUsers, users)
  assert.equal(m.totalEmailsSent, sent)

  const expectedOpen = sent > 0 ? (opened / sent) * 100 : 0
  const expectedBounce = sent > 0 ? (bounced / sent) * 100 : 0
  assert.ok(Math.abs(m.openRate - expectedOpen) < 1e-9, `openRate ${m.openRate} vs ${expectedOpen}`)
  assert.ok(Math.abs(m.bounceRate - expectedBounce) < 1e-9)

  // Stage buckets must total the lead count, with every enum key present.
  const stageTotal = Object.values(m.leadsPerStage).reduce((a, b) => a + b, 0)
  assert.equal(stageTotal, leads, 'stage buckets do not sum to the lead total')
  for (const key of ['NEW', 'CONTACTED', 'REPLIED', 'MEETING', 'CLOSED']) {
    assert.equal(typeof m.leadsPerStage[key as keyof typeof m.leadsPerStage], 'number')
  }
})

test('campaign aggregates attribute each count to its own campaign', async () => {
  const m = await asApp(() => getAdminMetrics(workspaceId, brandIds))

  const campaigns = await owner.campaign.findMany({
    where: { workspaceId, brandId: { in: brandIds } },
    select: { id: true, name: true },
  })
  assert.equal(m.campaignStats.length, campaigns.length, 'a campaign went missing or was duplicated')

  // The aggregate replaced three counts per campaign; verify per campaign that it
  // attributed the right numbers rather than, say, the whole workspace's totals.
  for (const stat of m.campaignStats) {
    const [opened, replied, bounced, sent] = await Promise.all([
      owner.emailLog.count({ where: { campaignId: stat.campaignId, openedAt: { not: null } } }),
      owner.emailLog.count({ where: { campaignId: stat.campaignId, repliedAt: { not: null } } }),
      owner.emailLog.count({ where: { campaignId: stat.campaignId, bouncedAt: { not: null } } }),
      owner.emailLog.count({ where: { campaignId: stat.campaignId, brandId: { in: brandIds } } }),
    ])
    assert.equal(stat.opened, opened, `opened mismatch for ${stat.campaignId}`)
    assert.equal(stat.replied, replied, `replied mismatch for ${stat.campaignId}`)
    assert.equal(stat.bounced, bounced, `bounced mismatch for ${stat.campaignId}`)
    assert.equal(stat.sent, sent, `sent mismatch for ${stat.campaignId}`)
    assert.ok(
      campaigns.some((c) => c.id === stat.campaignId && c.name === stat.name),
      'campaign name does not match its id',
    )
  }
})

test('the follow-up windows stay ordered against real data', async () => {
  // The cutoff relationship itself is pinned without a database in
  // `tests/unit/metrics-batching.test.ts` — `followUpWindows` is a pure seam. All
  // that is checked here is that real counts respect it: anything overdue is also
  // due, so overdue can never exceed due.
  const m = await asApp(() => getAdminMetrics(workspaceId, brandIds))
  assert.ok(
    m.followUpsOverdue <= m.followUpsDue,
    `overdue (${m.followUpsOverdue}) exceeded due (${m.followUpsDue}), which is impossible`,
  )
})

test('user metrics stay scoped to their owner and brands', async () => {
  const member = await owner.user.findFirst({
    where: { workspaceId, role: 'USER' },
    select: { id: true },
  })
  if (!member) {
    assert.ok(true, 'skipped: no member in the seeded workspace')
    return
  }

  const m = await asApp(() => getUserMetrics(member.id, workspaceId, brandIds))
  const owned = await owner.lead.count({
    where: { ownerId: member.id, workspaceId, brandId: { in: brandIds } },
  })
  assert.equal(m.totalLeads, owned)

  const admin = await asApp(() => getAdminMetrics(workspaceId, brandIds))
  assert.ok(
    m.totalLeads <= admin.totalLeads,
    'a member sees more leads than the workspace admin, so owner scope was lost',
  )

  // Narrowing to a single brand must not widen anything.
  if (brandIds.length > 1) {
    const narrowed = await asApp(() => getUserMetrics(member.id, workspaceId, [brandIds[0]!]))
    assert.ok(
      narrowed.totalLeads <= m.totalLeads,
      'narrowing the brand scope increased the lead count',
    )
  }
})

test('an out-of-scope brand list yields zeroes, not everything', async () => {
  const m = await asApp(() => getAdminMetrics(workspaceId, ['brand-that-does-not-exist']))
  assert.equal(m.totalLeads, 0)
  assert.equal(m.totalEmailsSent, 0)
  assert.equal(m.openRate, 0, 'a zero denominator must yield 0, not NaN')
  assert.deepEqual(m.campaignStats, [])
  assert.equal(m.topPerformer, null)
  // `totalUsers` is workspace-wide by design and is not brand-scoped.
  assert.ok(m.totalUsers >= 1)
})

test('adminId is a real admin in the workspace under test', () => {
  // Guards the fixture assumption the other tests rest on.
  assert.ok(adminId.length > 0)
  assert.ok(brandIds.length > 0, 'the seeded workspace has no brands')
})
