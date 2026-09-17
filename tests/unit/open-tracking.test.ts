/**
 * Open tracking, end to end.
 *
 * Before this, opens were recorded only from provider webhooks. Resend emits
 * `email.opened` only when open tracking is enabled on the domain and a webhook
 * is configured, and production had no open on any Resend-sent email. Every
 * outreach email now carries our own signed 1×1 pixel.
 *
 * Also pinned: an open arriving after a reply or bounce used to overwrite that
 * status with OPENED. It now only records `openedAt`.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { NextRequest } from 'next/server'

import { createHarness, seedBasics, type Harness } from './helpers/service-harness'
import {
  openPixelHtml,
  openTrackingToken,
  TRANSPARENT_GIF,
  verifyOpenTrackingToken,
} from '@/lib/email/openTracking'

const env = process.env as Record<string, string | undefined>
env.JWT_REFRESH_SECRET ??= 'test-only-refresh-secret-not-a-real-key'

const MID = '<abc123.def456@tetramagnet.invalid>'

// ── the token ───────────────────────────────────────────────────────────────

test('a token round-trips to the message it was issued for', () => {
  const token = openTrackingToken(MID)!
  assert.match(token, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{32}$/)
  assert.equal(verifyOpenTrackingToken(token), MID)
})

test('forged, tampered and malformed tokens are rejected', () => {
  const token = openTrackingToken(MID)!
  const [payload, mac] = token.split('.')
  const other = Buffer.from('<someone-else@tetramagnet.invalid>').toString('base64url')

  assert.equal(verifyOpenTrackingToken(`${other}.${mac}`), null, 'a MAC for one message must not validate another')
  const flipped = mac!.slice(0, -1) + (mac!.endsWith('A') ? 'B' : 'A')
  assert.equal(verifyOpenTrackingToken(`${payload}.${flipped}`), null, 'one changed MAC character')
  assert.equal(verifyOpenTrackingToken(`${payload}.`), null)
  assert.equal(verifyOpenTrackingToken(payload!), null)
  assert.equal(verifyOpenTrackingToken(''), null)
  assert.equal(verifyOpenTrackingToken(`${payload}.${'x'.repeat(600)}`), null)
})

test('a token signed with a different secret does not verify', () => {
  const token = openTrackingToken(MID)!
  env.TRACKING_SECRET = 'a-different-test-only-secret'
  try {
    assert.equal(verifyOpenTrackingToken(token), null)
  } finally {
    delete env.TRACKING_SECRET
  }
})

test('the pixel is a 1x1 image pointing at the tracking route', () => {
  const html = openPixelHtml('https://app.tetramagnet.invalid/', MID)
  const src = /src="([^"]+)"/.exec(html)?.[1]
  assert.ok(src?.startsWith('https://app.tetramagnet.invalid/api/track/open/'), 'no double slash, correct route')
  assert.equal(verifyOpenTrackingToken(src!.split('/').pop()!), MID)
  assert.match(html, /width="1" height="1"/)
  assert.doesNotMatch(html, /display:\s*none/, 'hidden images are not fetched by some clients')
})

// ── sending ─────────────────────────────────────────────────────────────────

const send = (h: Harness, key: string) =>
  h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js').dispatchOutreach({
    brandId: 'brand1', workspaceId: 'ws1', ownerId: 'owner1', leadId: 'lead1', senderAccountId: 'snd1',
    subject: 'Hello', body: 'Body', source: 'MANUAL' as never, idempotencyKey: key,
  })

test('every outreach email carries a pixel for its own Message-ID', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)

  const result = await send(h, 'k1')
  assert.equal(result.ok, true)

  const log = h.prisma.emailLog.rows.find((r) => r['id'] === result.emailLogId)!
  const html = h.provider.calls[0]!.html ?? ''
  const token = /\/api\/track\/open\/([^"]+)"/.exec(html)?.[1]
  assert.ok(token, 'the HTML handed to the provider must contain the pixel')
  assert.equal(verifyOpenTrackingToken(token!), log['rfcMessageId'])
  assert.doesNotMatch(String(log['body'] ?? ''), /track\/open/, 'the stored body stays free of the pixel')
})

test('campaign, follow-up and retry sends get the pixel through the shared sender', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const sender = h.load<typeof import('@/lib/email/sender')>('lib/email/sender.js')

  const result = await sender.sendEmail({
    to: 'lea.dee@example.com', senderAccountId: 'snd1', subject: 'Retry', body: 'Body',
    leadId: 'lead1', sentById: 'owner1', idempotencyKey: sender.retryIdempotencyKey('orig', 1),
  })
  assert.equal(result.success, true)
  const log = h.prisma.emailLog.rows.find((r) => r['id'] === result.emailLogId)!
  const token = /\/api\/track\/open\/([^"]+)"/.exec(h.provider.calls[0]!.html ?? '')?.[1]
  assert.equal(verifyOpenTrackingToken(token ?? ''), log['rfcMessageId'])
})

// Every outreach path — manual, campaign (lib/email/dispatcher.ts), follow-up
// retry (lib/retry/engine.ts), worker and the lead
// send route — reaches the provider only through `dispatchOutreach`, which adds
// the pixel. These guards fail if a new path calls a provider directly.
const REPO_ROOT = process.cwd()

function sourceFiles(dir: string): string[] {
  return readdirSync(path.join(REPO_ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const relative = path.join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(relative)
    return /\.tsx?$/.test(entry.name) ? [relative.replace(/\\/g, '/')] : []
  })
}

const read = (file: string) => readFileSync(path.join(REPO_ROOT, file), 'utf8')

test('only the dispatch service hands outreach to a provider', () => {
  const files = ['app', 'lib', 'components'].flatMap(sourceFiles)
  assert.ok(files.includes('lib/server/dispatch.ts'), `expected source under ${REPO_ROOT}`)

  const importsProviderSend = files.filter((f) =>
    /import\s*\{[^}]*\bsendEmail\b[^}]*\}\s*from\s*['"](@\/lib\/email|\.)\/sendEmail['"]/.test(read(f)))
  assert.deepEqual(importsProviderSend, ['lib/server/dispatch.ts'])

  const callsProviderDirectly = files.filter((f) => /sendViaResend|sendViaBrevo|\.emails\.send\(|api\.brevo\.com/.test(read(f)))
  assert.deepEqual(callsProviderDirectly.sort(), [
    'lib/email/providers/brevo.ts',
    'lib/email/providers/resend.ts',
    'lib/email/sendEmail.ts',
    'lib/email/transactional.ts',
  ])

  for (const f of ['lib/email/dispatcher.ts', 'lib/retry/engine.ts']) {
    assert.match(read(f), /from ['"](\.|@\/lib\/email)\/sender['"]/, `${f} must send through lib/email/sender`)
  }
  assert.match(read('lib/email/sender.ts'), /dispatchOutreach\(/)
})

test('account emails (password reset, verification) carry no tracking pixel', () => {
  assert.doesNotMatch(read('lib/email/transactional.ts'), /openTracking|openPixelHtml|track\/open/)
})

// ── the endpoint ────────────────────────────────────────────────────────────

type PixelRoute = typeof import('@/app/api/track/open/[token]/route')

async function hit(h: Harness, token: string) {
  const route = h.load<PixelRoute>('app/api/track/open/[token]/route.js')
  const res = await route.GET(new NextRequest(`https://app.invalid/api/track/open/${token}`), { params: { token } })
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'image/gif')
  assert.match(res.headers.get('cache-control') ?? '', /no-store/)
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), TRANSPARENT_GIF)
}

async function seedSent(h: Harness, overrides: Record<string, unknown> = {}) {
  await seedBasics(h.prisma)
  await h.prisma.campaign.create({ data: { id: 'camp1', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1', opened: 0 } })
  return h.prisma.emailLog.create({ data: {
    id: 'log1', workspaceId: 'ws1', brandId: 'brand1', leadId: 'lead1', ownerId: 'owner1', campaignId: 'camp1',
    status: 'SENT', openedAt: null, rfcMessageId: MID, providerMessageId: 'prov-1', ...overrides,
  } })
}

const row = (h: Harness) => h.prisma.emailLog.rows.find((r) => r['id'] === 'log1')!
const campaignOpened = (h: Harness) => h.prisma.campaign.rows.find((r) => r['id'] === 'camp1')!['opened']

test('the first pixel load marks the email OPENED; repeats change nothing', async () => {
  const h = createHarness()
  await seedSent(h)
  const token = openTrackingToken(MID)!

  await hit(h, token)
  const openedAt = row(h)['openedAt']
  assert.equal(row(h)['status'], 'OPENED')
  assert.ok(openedAt instanceof Date)
  assert.equal(campaignOpened(h), 1)

  await hit(h, token)
  await hit(h, token)
  assert.equal(row(h)['openedAt'], openedAt, 'the first open time is kept')
  assert.equal(campaignOpened(h), 1, 'the campaign counts an email once')
})

test('a forged token still gets the GIF but records nothing', async () => {
  const h = createHarness()
  await seedSent(h)
  const forged = `${Buffer.from(MID).toString('base64url')}.${'A'.repeat(32)}`

  await hit(h, forged)
  await hit(h, 'not-a-token')
  assert.equal(row(h)['status'], 'SENT')
  assert.equal(row(h)['openedAt'], null)
})

test('an open after a reply, click, bounce or failure records openedAt without changing status', async () => {
  for (const status of ['REPLIED', 'CLICKED', 'BOUNCED', 'FAILED']) {
    const h = createHarness()
    await seedSent(h, { status })
    await hit(h, openTrackingToken(MID)!)
    assert.equal(row(h)['status'], status)
    assert.ok(row(h)['openedAt'] instanceof Date)
  }
})

// ── the notification ────────────────────────────────────────────────────────

const notifications = (h: Harness) => h.prisma.notification.rows

test('the first open notifies the owner, naming the lead and the subject', async () => {
  const h = createHarness()
  await seedSent(h, { subject: 'Quick question' })

  await hit(h, openTrackingToken(MID)!)

  assert.equal(notifications(h).length, 1)
  const note = notifications(h)[0]!
  assert.equal(note['userId'], 'owner1', 'it goes to whoever the outreach belongs to')
  assert.equal(note['type'], 'EMAIL_OPENED')
  assert.equal(note['workspaceId'], 'ws1')
  assert.equal(note['href'], '/leads/lead1')
  assert.match(String(note['title']), /Lea Dee/, 'names the lead')
  assert.match(String(note['message']), /Quick question/, 'names the subject')
  assert.match(String(note['message']), /opened at .+\d\d:\d\d/, 'says when it was opened')
  assert.equal(note['dedupeKey'], 'email_opened:log1')
})

test('repeat opens, and a webhook after the pixel, do not notify again', async () => {
  const h = createHarness()
  await seedSent(h)
  const emails = h.load<typeof import('@/lib/db/emails')>('lib/db/emails.js')

  await hit(h, openTrackingToken(MID)!)
  await hit(h, openTrackingToken(MID)!)
  await emails.markEmailOpenedByProviderMessageId('prov-1')

  assert.equal(notifications(h).length, 1)
})

test('an open on an email with no owner records the open and skips the notification', async () => {
  const h = createHarness()
  await seedSent(h, { ownerId: null, sentById: null })

  await hit(h, openTrackingToken(MID)!)

  assert.ok(row(h)['openedAt'] instanceof Date, 'the open is still recorded')
  assert.equal(notifications(h).length, 0)
})

test('pixel and provider webhook for the same email count one open', async () => {
  const h = createHarness()
  await seedSent(h)
  const emails = h.load<typeof import('@/lib/db/emails')>('lib/db/emails.js')

  await emails.markEmailOpenedByProviderMessageId('prov-1')
  const openedAt = row(h)['openedAt']
  await hit(h, openTrackingToken(MID)!)

  assert.equal(row(h)['openedAt'], openedAt)
  assert.equal(campaignOpened(h), 1)
})

test('manual follow-up tasks are reminders and have no email-sending path', () => {
  for (const f of ['lib/email/followup-dispatcher.ts', 'lib/jobs/send-followups.ts', 'app/api/followups/dispatch/route.ts']) {
    assert.equal(existsSync(path.join(REPO_ROOT, f)), false, `${f} must not come back: tasks never send email`)
  }
  assert.doesNotMatch(read('lib/jobs/scheduler.ts'), /send-followups|sendFollowUps/)
})
