/**
 * Click tracking, end to end.
 *
 * Outbound links are wrapped through a signed redirect; the destination lives
 * inside the token, so the endpoint cannot be used as an open redirect.
 * Pinned here: rewriting rules (unsubscribe/mailto untouched), token forgery,
 * first-click-wins, no status downgrade after a reply, and prefetch/HEAD not
 * recording.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'

import { createHarness, seedBasics, type Harness } from './helpers/service-harness'
import {
  clickTrackingToken,
  rewriteLinksForClickTracking,
  verifyClickTrackingToken,
} from '@/lib/email/clickTracking'

const env = process.env as Record<string, string | undefined>
env.JWT_REFRESH_SECRET ??= 'test-only-refresh-secret-not-a-real-key'

const MID = '<abc123.def456@tetramagnet.invalid>'
const APP = 'https://app.tetramagnet.invalid'

// ── the token ───────────────────────────────────────────────────────────────

test('a token round-trips to its message and destination', () => {
  const token = clickTrackingToken(MID, 'https://example.com/pricing?plan=pro')!
  assert.deepEqual(verifyClickTrackingToken(token), {
    rfcMessageId: MID,
    url: 'https://example.com/pricing?plan=pro',
  })
})

test('forged, tampered and non-http destinations are rejected', () => {
  const token = clickTrackingToken(MID, 'https://example.com/')!
  const [payload, mac] = token.split('.')
  const evil = Buffer.from(JSON.stringify({ m: MID, u: 'https://evil.example/' })).toString('base64url')

  assert.equal(verifyClickTrackingToken(`${evil}.${mac}`), null, 'a MAC for one destination must not validate another')
  const flipped = mac!.slice(0, -1) + (mac!.endsWith('A') ? 'B' : 'A')
  assert.equal(verifyClickTrackingToken(`${payload}.${flipped}`), null)
  assert.equal(verifyClickTrackingToken('not-a-token'), null)
  assert.equal(clickTrackingToken(MID, 'javascript:alert(1)'), null)
  assert.equal(clickTrackingToken(MID, 'mailto:a@example.com'), null)
  assert.equal(clickTrackingToken(MID, 'https://user:pass@example.com/'), null)
})

// ── rewriting ───────────────────────────────────────────────────────────────

test('http(s) links are wrapped; unsubscribe, mailto and fragments are not', () => {
  const html =
    '<p>See <a href="https://example.com/a?x=1&amp;y=2">this</a> and ' +
    "<a href='http://example.com/b'>that</a>. " +
    '<a href="mailto:hi@example.com">mail</a> ' +
    '<a href="https://app.tetramagnet.invalid/api/unsubscribe?token=abc">unsubscribe</a> ' +
    '<a href="#top">top</a></p>'
  const out = rewriteLinksForClickTracking(html, APP, MID)

  const wrapped = [...out.matchAll(/\/api\/track\/click\/([A-Za-z0-9_.-]+)"/g)].map((m) => m[1] as string)
  assert.equal(wrapped.length, 2)
  assert.deepEqual(
    wrapped.map((t) => verifyClickTrackingToken(t)?.url).sort(),
    ['http://example.com/b', 'https://example.com/a?x=1&y=2'],
  )
  assert.match(out, /href="mailto:hi@example\.com"/)
  assert.match(out, /href="https:\/\/app\.tetramagnet\.invalid\/api\/unsubscribe\?token=abc"/)
  assert.match(out, /href="#top"/)
})

test('an outreach email carries wrapped links for its own Message-ID', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const dispatch = h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js')

  const result = await dispatch.dispatchOutreach({
    brandId: 'brand1', workspaceId: 'ws1', ownerId: 'owner1', leadId: 'lead1', senderAccountId: 'snd1',
    subject: 'Hello', body: 'See <a href="https://example.com/offer">the offer</a>',
    source: 'MANUAL' as never, idempotencyKey: 'click-k1',
  })
  assert.equal(result.ok, true)

  const log = h.prisma.emailLog.rows.find((r) => r['id'] === result.emailLogId)!
  const html = h.provider.calls[0]!.html ?? ''
  const token = /\/api\/track\/click\/([A-Za-z0-9_.-]+)"/.exec(html)?.[1]
  assert.ok(token, 'the HTML handed to the provider must contain the wrapped link')
  assert.deepEqual(verifyClickTrackingToken(token!), {
    rfcMessageId: log['rfcMessageId'],
    url: 'https://example.com/offer',
  })
  assert.doesNotMatch(String(log['body'] ?? ''), /track\/click/, 'the stored body stays free of tracking')
})

// ── the endpoint ────────────────────────────────────────────────────────────

type ClickRoute = typeof import('@/app/api/track/click/[token]/route')

async function seedSent(h: Harness, overrides: Record<string, unknown> = {}) {
  await seedBasics(h.prisma)
  await h.prisma.campaign.create({ data: { id: 'camp1', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1', opened: 0 } })
  return h.prisma.emailLog.create({ data: {
    id: 'log1', workspaceId: 'ws1', brandId: 'brand1', leadId: 'lead1', ownerId: 'owner1', campaignId: 'camp1',
    status: 'SENT', openedAt: null, clickedAt: null, rfcMessageId: MID, ...overrides,
  } })
}

const row = (h: Harness) => h.prisma.emailLog.rows.find((r) => r['id'] === 'log1')!

async function hit(h: Harness, token: string, headers: Record<string, string> = {}) {
  const route = h.load<ClickRoute>('app/api/track/click/[token]/route.js')
  return route.GET(
    new NextRequest(`https://app.invalid/api/track/click/${token}`, { headers }),
    { params: Promise.resolve({ token }) },
  )
}

test('the first click marks CLICKED and redirects; repeats change nothing', async () => {
  const h = createHarness()
  await seedSent(h)
  const token = clickTrackingToken(MID, 'https://example.com/landing')!

  const res = await hit(h, token)
  assert.equal(res.status, 302)
  assert.equal(res.headers.get('location'), 'https://example.com/landing')
  assert.equal(row(h)['status'], 'CLICKED')
  assert.ok(row(h)['clickedAt'] instanceof Date)
  assert.ok(row(h)['openedAt'] instanceof Date, 'a click implies an open')
  const clickedAt = row(h)['clickedAt']

  await hit(h, token)
  assert.equal(row(h)['clickedAt'], clickedAt, 'the first click time is kept')
})

test('a click after a reply records clickedAt without downgrading status', async () => {
  const h = createHarness()
  await seedSent(h, { status: 'REPLIED', openedAt: new Date() })
  const res = await hit(h, clickTrackingToken(MID, 'https://example.com/')!)
  assert.equal(res.status, 302)
  assert.equal(row(h)['status'], 'REPLIED')
  assert.ok(row(h)['clickedAt'] instanceof Date)
})

test('a forged token gets a 404 and records nothing', async () => {
  const h = createHarness()
  await seedSent(h)
  const forged = `${Buffer.from(JSON.stringify({ m: MID, u: 'https://evil.example/' })).toString('base64url')}.${'A'.repeat(32)}`
  const res = await hit(h, forged)
  assert.equal(res.status, 404)
  assert.equal(row(h)['status'], 'SENT')
  assert.equal(row(h)['clickedAt'], null)
})

test('prefetch and HEAD redirect/answer without recording', async () => {
  const h = createHarness()
  await seedSent(h)
  const token = clickTrackingToken(MID, 'https://example.com/')!

  const prefetch = await hit(h, token, { purpose: 'prefetch' })
  assert.equal(prefetch.status, 302)
  assert.equal(row(h)['clickedAt'], null)

  const route = h.load<ClickRoute>('app/api/track/click/[token]/route.js')
  const head = await route.HEAD(
    new NextRequest(`https://app.invalid/api/track/click/${token}`, { method: 'HEAD' }),
    { params: Promise.resolve({ token }) },
  )
  assert.equal(head.status, 200)
  assert.equal(row(h)['clickedAt'], null)
})
