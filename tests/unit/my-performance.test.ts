/**
 * "My Performance" on the member dashboard.
 *
 * Members lost the team Performance page when it became an admin-only Settings
 * tab. The dashboard now shows their own figures, computed by the same
 * `performanceForUser` the team table uses, from `/api/performance/me`.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import { createHarness, type Harness } from './helpers/service-harness'

type Perf = typeof import('@/lib/server/performance')

const ROOT = path.resolve(__dirname, '..', '..', '..')
const read = (...p: string[]) => fs.readFileSync(path.join(ROOT, ...p), 'utf8')

const U2 = { id: 'u2', name: 'Bo', email: 'u2@example.invalid', role: 'USER' }

async function seed(): Promise<Harness> {
  const h = createHarness()
  const p = h.prisma
  await p.workspace.create({ data: { id: 'ws1', name: 'W', timezone: 'UTC', emailProvider: 'auto' } })
  for (const b of ['b1', 'b2']) await p.brand.create({ data: { id: b, workspaceId: 'ws1', name: b, slug: b } })
  for (const [id, name, role] of [['u1', 'Ann', 'USER'], ['u2', 'Bo', 'USER']]) {
    await p.user.create({ data: { id, name, email: `${id}@example.invalid`, role, workspaceId: 'ws1' } })
  }

  let n = 0
  const lead = async (owner: string, brand: string) => {
    const id = `lead${++n}`
    await p.lead.create({ data: { id, workspaceId: 'ws1', brandId: brand, ownerId: owner, firstName: 'L', lastName: id, email: `${id}@x.invalid`, normalizedEmail: `${id}@x.invalid`, company: 'A' } })
    return id
  }
  const log = (sentById: string, leadId: string, brandId: string, o: Record<string, unknown> = {}) =>
    p.emailLog.create({ data: {
      id: `log${++n}`, workspaceId: 'ws1', brandId, leadId, sentById, ownerId: sentById, to: 'x', subject: 's', body: 'b',
      status: 'SENT', outcome: 'ACCEPTED', source: 'SEQUENCE_INITIAL', openedAt: null, bouncedAt: null, repliedAt: null,
      campaignId: null, batchId: null, createdAt: new Date('2026-09-10T10:00:00Z'), ...o,
    } })

  const a = await lead('u2', 'b1'); const b = await lead('u2', 'b1'); const c = await lead('u2', 'b1'); const d = await lead('u2', 'b1')
  await log('u2', a, 'b1', { openedAt: new Date(), clickedAt: new Date() })
  await log('u2', a, 'b1', { source: 'SEQUENCE_FOLLOWUP', openedAt: new Date(), repliedAt: new Date() })
  await log('u2', b, 'b1', { source: 'SEQUENCE_FOLLOWUP' })
  await log('u2', c, 'b1', { bouncedAt: new Date() })
  await log('u2', d, 'b1', { source: 'SEQUENCE_FOLLOWUP', outcome: 'FAILED', status: 'FAILED' }) // not sent, not a follow-up sent
  await log('u2', d, 'b1', { source: 'TRANSACTIONAL' })                                         // never outreach
  // Other brand and other user: excluded by the brand filter and by sentById.
  const e = await lead('u2', 'b2')
  await log('u2', e, 'b2', { source: 'SEQUENCE_FOLLOWUP', openedAt: new Date() })
  const f = await lead('u1', 'b1')
  await log('u1', f, 'b1', { source: 'SEQUENCE_FOLLOWUP', repliedAt: new Date() })
  return h
}

test('my performance counts only my accepted outreach in the selected brand', async () => {
  const h = await seed()
  const perf = h.load<Perf>('lib/server/performance.js')
  const mine = await perf.myPerformance('ws1', U2, { brandIds: ['b1'] })
  assert.deepEqual(mine, {
    emailsSent: 4,       // five b1 attempts, one failed; the transactional mail is not outreach
    opened: 2,
    openRate: 66.7,      // 2 opened / 3 delivered (the bounced mail to c is not delivered)
    clicked: 1,
    clickRate: 33.3,     // 1 clicked / 3 delivered
    replied: 1,          // distinct leads
    replyRate: 50,       // 1 replied lead / 2 contacted leads (a, b; c's only mail bounced)
    followUpsSent: 2,    // accepted SEQUENCE_FOLLOWUP only
    bounced: 1,
    bounceRate: 25,      // 1 / 4
  })
})

test('my performance uses the team table’s own figures', async () => {
  const h = await seed()
  const perf = h.load<Perf>('lib/server/performance.js')
  const filters = { brandIds: ['b1'] }
  const [mine, row] = await Promise.all([perf.myPerformance('ws1', U2, filters), perf.performanceForUser('ws1', U2, filters)])
  assert.equal(mine.emailsSent, row.emailsAccepted)
  assert.equal(mine.opened, row.opened)
  assert.equal(mine.clicked, row.clicked)
  assert.equal(mine.replied, row.leadsReplied)
  assert.equal(mine.replyRate, row.replyRate)
  assert.equal(mine.bounced, row.bounced)
})

test('the admin Performance tab reads only fields the real API returns', async () => {
  // Regression: the tab read `emailsSent` and `replied`, which the server never
  // sent, so both columns rendered "undefined" outside mock mode.
  const h = await seed()
  const row = await h.load<Perf>('lib/server/performance.js').performanceForUser('ws1', U2, {})
  const panel = read('components', 'settings', 'PerformancePanel.tsx')
  const columns = panel.slice(panel.indexOf('const COLUMNS'), panel.indexOf(']', panel.indexOf('const COLUMNS')))
  const keys = Array.from(columns.matchAll(/key: '([^']+)'/g), (m) => m[1]!)
  assert.ok(keys.includes('emailsAccepted') && keys.includes('leadsReplied'))
  for (const key of keys) assert.ok(key in row, `the Performance tab reads "${key}", which the API does not return`)
})

test('with nothing sent every rate is zero, not NaN', async () => {
  const h = await seed()
  const perf = h.load<Perf>('lib/server/performance.js')
  const none = await perf.myPerformance('ws1', { ...U2, id: 'u1' }, { brandIds: ['b2'] })
  assert.deepEqual(none, { emailsSent: 0, opened: 0, openRate: 0, clicked: 0, clickRate: 0, replied: 0, replyRate: 0, followUpsSent: 0, bounced: 0, bounceRate: 0 })
})

test('the route serves only the caller, over the caller’s brand scope', () => {
  const route = read('app', 'api', 'performance', 'me', 'route.ts')
  assert.match(route, /withActor\(/)
  assert.match(route, /id: actor\.userId/)
  assert.ok(!/searchParams|userId'/.test(route), 'the route must not accept a user to report on')
  assert.match(route, /scopedBrandIds\(await resolveBrandContext\(actor, req\.url\)\)/)
})

test('the dashboard shows My Performance to members only, above Recent Activity', () => {
  const dashboard = read('app', 'dashboard', 'reports', 'page.tsx')
  assert.match(dashboard, /\{!isAdmin && <MyPerformance \/>\}/)
  assert.ok(dashboard.indexOf('<MetricsContent') < dashboard.indexOf('<MyPerformance />'), 'it belongs below the metrics')
  assert.ok(dashboard.indexOf('<MyPerformance />') < dashboard.indexOf('<RecentActivity />'), 'Recent Activity stays below it')
  const section = read('components', 'dashboard', 'MyPerformance.tsx')
  for (const label of ['Emails Sent', 'Emails Opened', 'Links Clicked', 'Replies Received', 'Follow-ups Sent', 'Bounce Rate']) {
    assert.match(section, new RegExp(`label="${label}"`), `missing the ${label} card`)
  }
  assert.match(section, />My Performance</)
})
