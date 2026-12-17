/**
 * Dashboard metric definitions, and the sidebar round-2 changes.
 *
 * Verified against production data before changing anything: the figures shown
 * (open 7.7%, reply 15.4%) were right for that workspace's current rows, but the
 * formulas were not, and would drift as data grew:
 *   - "sent" was `status != FAILED`, so a bounced email counted as delivered;
 *   - reply rate counted emails flagged replied, missing replies recorded by
 *     hand (a second workspace showed 2 flagged emails for 3 replying leads);
 *   - a member's "overdue" follow-ups compared against *now*, so it always
 *     equalled "due";
 *   - "start of today" was the server's day, not the workspace's.
 * Click tracking now records clicks, so the Click Rate card is shown and
 * click rate is measured against delivered email like open rate.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import { createHarness } from './helpers/service-harness'

const ROOT = path.resolve(__dirname, '..', '..', '..')
const read = (...p: string[]) => fs.readFileSync(path.join(ROOT, ...p), 'utf8')
type Metrics = typeof import('@/lib/db/metrics')

// ── "today" in the workspace's zone ─────────────────────────────────────────

test('start of today is computed in the workspace time zone', () => {
  const { h } = { h: createHarness() }
  const { startOfDayInTimeZone } = h.load<Metrics>('lib/db/metrics.js')
  const now = new Date('2026-09-15T20:30:00.000Z')
  // UTC: the same calendar day.
  assert.equal(startOfDayInTimeZone(now, 'UTC').toISOString(), '2026-09-15T00:00:00.000Z')
  // Sydney (AEST, UTC+10 in September): it is already 06:30 on the 16th.
  assert.equal(startOfDayInTimeZone(now, 'Australia/Sydney').toISOString(), '2026-09-15T14:00:00.000Z')
  // Karachi (UTC+5): 01:30 on the 16th.
  assert.equal(startOfDayInTimeZone(now, 'Asia/Karachi').toISOString(), '2026-09-15T19:00:00.000Z')
  // A broken stored zone falls back to UTC rather than failing the dashboard.
  assert.equal(startOfDayInTimeZone(now, 'Not/AZone').toISOString(), '2026-09-15T00:00:00.000Z')
})

// ── member metric definitions ───────────────────────────────────────────────

const WS = 'ws1'
const ME = 'u1'

function seed(timezone = 'UTC') {
  const h = createHarness()
  h.prisma.workspace.rows.push({ id: WS, name: 'W', timezone })
  h.prisma.lead.rows.push(
    { id: 'l1', workspaceId: WS, brandId: 'b1', ownerId: ME, stage: 'CONTACTED' },
    { id: 'l2', workspaceId: WS, brandId: 'b1', ownerId: ME, stage: 'REPLIED' },
  )
  const log = (id: string, extra: Record<string, unknown>) => ({
    id, workspaceId: WS, brandId: 'b1', sentById: ME, leadId: 'l1', campaignId: null,
    status: 'SENT', outcome: 'ACCEPTED', source: 'MANUAL',
    openedAt: null, repliedAt: null, clickedAt: null, bouncedAt: null, ...extra,
  })
  h.prisma.emailLog.rows.push(
    log('d1', { openedAt: new Date(), clickedAt: new Date() }),
    log('d2', {}),
    log('d3', { source: 'SEQUENCE_INITIAL' }),
    log('d4', { source: 'SEQUENCE_FOLLOWUP' }),
    // Sent but bounced: counts as sent, not as delivered — even though a
    // bounce notification arrived after an "open".
    log('bounced', { status: 'BOUNCED', bouncedAt: new Date(), openedAt: new Date(), clickedAt: new Date() }),
    // Never sent.
    log('failed', { status: 'FAILED', outcome: 'FAILED' }),
    log('uncertain', { status: 'FAILED', outcome: 'UNCERTAIN' }),
    // Account mail is not outreach.
    log('account', { source: 'TRANSACTIONAL', openedAt: new Date() }),
  )
  h.prisma.leadReply.rows.push(
    // l1 replied twice — one lead. l2's reply was recorded by hand, but l2
    // was never delivered mail in this scope, so it is outside the cohort.
    { id: 'r1', workspaceId: WS, brandId: 'b1', leadId: 'l1', source: 'PROVIDER', providerMessageId: 'p1' },
    { id: 'r2', workspaceId: WS, brandId: 'b1', leadId: 'l1', source: 'PROVIDER', providerMessageId: 'p2' },
    { id: 'r3', workspaceId: WS, brandId: 'b1', leadId: 'l2', source: 'MANUAL', providerMessageId: null },
  )
  return h
}

test('rates are measured against delivered email, and replies count leads', async () => {
  const h = seed()
  const m = await h.load<Metrics>('lib/db/metrics.js').getUserMetrics(ME, WS, ['b1'])

  // Sent = accepted outreach: d1–d4 and the bounced one.
  assert.equal(m.totalEmailsSent, 5)
  // Delivered = d1–d4. One of them opened → 25% (the bounced "open" is excluded).
  assert.equal(m.openRate, 25)
  // One delivered email clicked → 25% (the bounced "click" is excluded too).
  assert.equal(m.clickRate, 25)
  // Cohort reply rate: only l1 both replied and was delivered mail here
  // (l2's hand-recorded reply has no delivered mail in scope) → 1 / 4 = 25%.
  assert.equal(m.replyRate, 25)
})

test('the reply rate never exceeds 100%', async () => {
  const h = seed()
  // Many replying leads, one delivered email.
  h.prisma.emailLog.rows = h.prisma.emailLog.rows.filter((r) => r['id'] === 'd1')
  for (let i = 0; i < 5; i++) {
    h.prisma.leadReply.rows.push({ id: `x${i}`, workspaceId: WS, brandId: 'b1', leadId: `lx${i}`, source: 'MANUAL', providerMessageId: null })
  }
  const m = await h.load<Metrics>('lib/db/metrics.js').getUserMetrics(ME, WS, ['b1'])
  assert.equal(m.replyRate, 100)
})

test('a member’s overdue follow-ups are those scheduled before today, not before now', async () => {
  const h = seed('UTC')
  const now = Date.now()
  h.prisma.followUp.rows.push(
    { id: 'old', brandId: 'b1', userId: ME, leadId: 'l1', done: false, scheduledAt: new Date(now - 3 * 86_400_000) },
    { id: 'justNow', brandId: 'b1', userId: ME, leadId: 'l1', done: false, scheduledAt: new Date(now - 1000) },
    { id: 'later', brandId: 'b1', userId: ME, leadId: 'l1', done: false, scheduledAt: new Date(now + 86_400_000) },
    { id: 'done', brandId: 'b1', userId: ME, leadId: 'l1', done: true, scheduledAt: new Date(now - 3 * 86_400_000) },
  )
  const m = await h.load<Metrics>('lib/db/metrics.js').getUserMetrics(ME, WS, ['b1'])
  assert.equal(m.followUpsDue, 2, 'due = not done and scheduled at or before now')
  // `justNow` is due but not overdue — unless the test runs in the first second
  // after UTC midnight, which the scheduled offset makes vanishingly unlikely.
  assert.equal(m.followUpsOverdue, 1, 'overdue = not done and scheduled before the start of today')
})

test('the dashboard shows a Click Rate card now that clicks are recorded', () => {
  const page = read('app', 'dashboard', 'page.tsx')
  assert.match(page, /label="Click Rate"/)
  assert.match(page, /label="Open Rate"/)
  assert.match(page, /label="Reply Rate"/)
})

// ── sidebar ─────────────────────────────────────────────────────────────────

test('the wordmark is large, two-tone, and has a tagline under it', () => {
  const sidebar = read('components', 'layout', 'Sidebar.tsx')
  assert.match(sidebar, /className="block text-2xl font-bold[^"]*"[\s\S]*?out<span className="text-accent">reach<\/span>/)
  assert.match(sidebar, /<p className="mt-1\.5 text-xs text-muted">Email Outreach Platform<\/p>/)
})

test('Settings is pinned to the bottom, outside the scrolling list', () => {
  const sidebar = read('components', 'layout', 'Sidebar.tsx')
  const nav = sidebar.slice(sidebar.indexOf('<nav'), sidebar.indexOf('</nav>'))
  assert.ok(!/'\/settings'/.test(sidebar.slice(sidebar.indexOf('const NAV_ITEMS'), sidebar.indexOf('const SETTINGS_ITEM'))),
    'Settings is still in the scrolling list')
  assert.ok(!/SETTINGS_ITEM/.test(nav), 'Settings renders inside the scrolling nav')
  assert.match(sidebar, /flex-1 min-h-0 overflow-y-auto/, 'only the list should scroll')
  // The pinned footer is the whole admin section: its heading, then Settings.
  assert.match(sidebar, /<div className="sticky bottom-0 shrink-0 border-t border-border bg-bg2[^"]*"[^>]*>\s*<p id="sidebar-admin-heading"[^>]*>\s*Admin\s*<\/p>\s*\{renderItem\(SETTINGS_ITEM\)\}/)
  assert.match(sidebar, /fixed inset-y-0 left-0 h-\[100dvh\]/)
})

test('the active item is white text on a solid violet background', () => {
  const sidebar = read('components', 'layout', 'Sidebar.tsx')
  assert.match(sidebar, /\? 'bg-\[rgb\(124,58,237\)\] text-white font-semibold/)
  assert.ok(!/bg-accent\/10 text-accent/.test(sidebar), 'the low-contrast gold active state is back')
})
