/**
 * Replies as Resend actually delivers them.
 *
 * Resend's `email.received` webhook carries `email_id`, addresses, subject and
 * the reply's own `message_id` — and no headers and no body. The production
 * outage this pins down: the route read `data.headers['in-reply-to']` off that
 * payload, found nothing, and stored every genuine reply as having "no
 * threading headers". Three real replies to real sends were lost that way.
 *
 * The payloads in this file are shaped exactly like the stored production
 * events (key names taken from `UnprocessedInboundEmail.rawPayload`), so a test
 * can only pass if the route fetches the message from the Received Emails API.
 *
 * Also covered: Brevo provider-id matching for mail that carries our own
 * `rfcMessageId`, and the one-time reprocessing of retained rows.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'

import { createHarness, type Harness } from './helpers/service-harness'

type InboundRoute = typeof import('../../app/api/webhooks/inbound/route')
type Reprocess = typeof import('@/lib/server/inboundReprocess')

function devMode() {
  ;(process.env as Record<string, string>).NODE_ENV = 'development'
  delete process.env.RESEND_INBOUND_WEBHOOK_SECRET
  delete process.env.RESEND_WEBHOOK_SECRET
}

/** The exact shape of a real `email.received` event: no `headers`, no body. */
const realEvent = (emailId: string, from = 'Lea Dee <lea@example.invalid>') => ({
  type: 'email.received',
  created_at: '2026-09-14T10:09:16.000Z',
  data: {
    cc: [],
    to: ['replies@inbound.invalid'],
    bcc: [],
    from,
    subject: 'Re: testing phase',
    email_id: emailId,
    created_at: '2026-09-14T10:09:16.000Z',
    message_id: '<CAFxyz-reply-own-id@mail.gmail.invalid>',
    attachments: [],
    received_for: ['replies@inbound.invalid'],
  },
})

async function setup(): Promise<Harness> {
  devMode()
  const h = createHarness()
  await h.prisma.workspace.create({ data: { id: 'ws1', name: 'WS', timezone: 'UTC', emailProvider: 'auto' } })
  await h.prisma.brand.create({ data: { id: 'brand1', workspaceId: 'ws1', name: 'B', slug: 'b' } })
  await h.prisma.user.create({ data: { id: 'admin1', name: 'Admin', email: 'admin@example.invalid', role: 'ADMIN', workspaceId: 'ws1' } })
  await h.prisma.user.create({ data: { id: 'owner1', name: 'Owner', email: 'owner@example.invalid', role: 'USER', workspaceId: 'ws1' } })
  await h.prisma.lead.create({ data: { id: 'lead1', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1', firstName: 'Lea', lastName: 'Dee', email: 'lea@example.invalid', normalizedEmail: 'lea@example.invalid', company: 'Acme' } })
  const log = (id: string, provider: string, rfcMessageId: string | null, providerMessageId: string | null) =>
    h.prisma.emailLog.create({ data: {
      id, workspaceId: 'ws1', brandId: 'brand1', leadId: 'lead1', ownerId: 'owner1', sentById: 'owner1',
      to: 'lea@example.invalid', subject: 'testing phase', body: 'b', status: 'SENT',
      provider, rfcMessageId, providerMessageId,
    } })
  await log('log-resend', 'resend', 'ours-resend@app.invalid', '4c89390f-resend-api-uuid')
  // Sent with our Message-ID, but Brevo reported (and put on the wire) its own.
  await log('log-brevo', 'brevo', 'ours-brevo@app.invalid', '202609141032.brevo-assigned@smtp-relay.mailin.invalid')
  return h
}

const post = async (h: Harness, body: unknown) => {
  const route = h.load<InboundRoute>('app/api/webhooks/inbound/route.js')
  const res = await route.POST(new NextRequest('http://localhost/api/webhooks/inbound', {
    method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
  }))
  return { status: res.status, body: await res.json() }
}

// ── Bug 1: headers and body come from the Received Emails API ───────────────

test('a real, header-less webhook event resolves through the fetched headers', async () => {
  const h = await setup()
  h.receiving.messages['in-1'] = {
    headers: { 'In-Reply-To': '<ours-resend@app.invalid>', References: '<ours-resend@app.invalid>' },
    text: 'Yes, happy to talk.\n\nOn Mon, someone wrote: …',
    html: null,
  }

  const res = await post(h, realEvent('in-1'))

  assert.equal(res.status, 200)
  assert.ok(!res.body.unmatched, `the reply was not matched: ${JSON.stringify(res.body)}`)
  assert.deepEqual(h.receiving.calls, ['in-1'], 'the route must fetch the received message by email_id')
  const reply = h.prisma.leadReply.rows[0]!
  assert.equal(reply['emailLogId'], 'log-resend')
  assert.equal(reply['providerMessageId'], 'in-1')
  assert.equal(h.prisma.unprocessedInboundEmail.rows.length, 0)
})

test('the stored reply body comes from the fetched message', async () => {
  const h = await setup()
  h.receiving.messages['in-body'] = { headers: { 'in-reply-to': '<ours-resend@app.invalid>' }, text: 'Plain answer', html: '<p>HTML answer</p>' }
  await post(h, realEvent('in-body'))
  assert.equal(h.prisma.leadReply.rows[0]!['bodyText'], 'Plain answer')
})

test('an HTML-only reply is stored as plain text, never as markup', async () => {
  const h = await setup()
  h.receiving.messages['in-html'] = {
    headers: { 'in-reply-to': '<ours-resend@app.invalid>' },
    text: null,
    html: '<div>Sounds good<br>Thanks</div><script>alert(1)</script>',
  }
  await post(h, realEvent('in-html'))
  const body = h.prisma.leadReply.rows[0]!['bodyText'] as string
  assert.equal(body, 'Sounds good\nThanks')
})

test('fetched headers win over anything in the payload', async () => {
  const h = await setup()
  h.receiving.messages['in-prec'] = { headers: { 'in-reply-to': '<ours-resend@app.invalid>' }, text: 'x', html: null }
  const event = realEvent('in-prec') as ReturnType<typeof realEvent> & { data: { headers?: Record<string, string> } }
  event.data.headers = { 'in-reply-to': '<ours-brevo@app.invalid>' }
  await post(h, event)
  assert.equal(h.prisma.leadReply.rows[0]!['emailLogId'], 'log-resend')
})

test('when the fetch fails the message is retained as headers-unavailable, not attributed', async () => {
  const h = await setup()
  h.receiving.failure = 'restricted-key'

  const res = await post(h, realEvent('in-fail'))

  assert.equal(res.body.unmatched, true)
  assert.equal(res.body.reason, 'headers-unavailable',
    'a failed fetch must not be reported as a message with no threading headers')
  assert.equal(h.prisma.leadReply.rows.length, 0)
  const row = h.prisma.unprocessedInboundEmail.rows[0]!
  assert.equal(row['reason'], 'headers-unavailable')
  assert.equal(row['providerInboundId'], 'in-fail', 'the email_id must be kept so the row can be reprocessed')
})

test('a genuinely unthreaded message is retained with its fetched body', async () => {
  const h = await setup()
  h.receiving.messages['in-new'] = { headers: { subject: 'Hello' }, text: 'A brand new message', html: '<p>A brand new message</p>' }

  const res = await post(h, realEvent('in-new'))

  assert.equal(res.body.reason, 'no-threading-headers')
  const row = h.prisma.unprocessedInboundEmail.rows[0]!
  assert.equal(row['bodyText'], 'A brand new message', 'unmatched mail must not be stored without content')
  assert.equal(row['bodyHtml'], '<p>A brand new message</p>')
})

// ── Bug 2: Brevo provider ids ───────────────────────────────────────────────

test('a reply to Brevo-assigned Message-ID resolves even though we set our own', async () => {
  const h = await setup()
  h.receiving.messages['in-brevo'] = {
    headers: { 'in-reply-to': '<202609141032.BREVO-assigned@smtp-relay.mailin.invalid>' },
    text: 'reply', html: null,
  }
  const res = await post(h, realEvent('in-brevo'))
  assert.ok(!res.body.unmatched)
  assert.equal(h.prisma.leadReply.rows[0]!['emailLogId'], 'log-brevo')
})

test('a Brevo id found only in References still resolves', async () => {
  const h = await setup()
  h.receiving.messages['in-brevo-ref'] = {
    headers: { references: '<unrelated@elsewhere.invalid> <202609141032.brevo-assigned@smtp-relay.mailin.invalid>' },
    text: 'reply', html: null,
  }
  await post(h, realEvent('in-brevo-ref'))
  assert.equal(h.prisma.leadReply.rows[0]!['emailLogId'], 'log-brevo')
})

test('a provider id shared by two Brevo messages is treated as unrecognised', async () => {
  const h = await setup()
  await h.prisma.emailLog.create({ data: {
    id: 'log-brevo-dupe', workspaceId: 'ws1', brandId: 'brand1', leadId: 'lead1', ownerId: 'owner1', sentById: 'owner1',
    to: 'lea@example.invalid', subject: 's', body: 'b', status: 'SENT', provider: 'brevo',
    rfcMessageId: 'ours-dupe@app.invalid', providerMessageId: '202609141032.brevo-assigned@smtp-relay.mailin.invalid',
  } })
  h.receiving.messages['in-amb'] = { headers: { 'in-reply-to': '<202609141032.brevo-assigned@smtp-relay.mailin.invalid>' }, text: 'r', html: null }

  const res = await post(h, realEvent('in-amb'))
  assert.equal(res.body.unmatched, true, 'an ambiguous provider id must not pick a conversation')
  assert.equal(h.prisma.leadReply.rows.length, 0)
})

test('a Resend API id is never matched as a provider id', async () => {
  const h = await setup()
  h.receiving.messages['in-uuid'] = { headers: { 'in-reply-to': '<4c89390f-resend-api-uuid>' }, text: 'r', html: null }
  const res = await post(h, realEvent('in-uuid'))
  assert.equal(res.body.unmatched, true)
})

// ── reprocessing retained rows ──────────────────────────────────────────────

async function retained(h: Harness, id: string, emailId: string) {
  await h.prisma.unprocessedInboundEmail.create({ data: {
    id, provider: 'resend-inbound', providerInboundId: emailId, eventId: emailId,
    fromEmail: 'lea@example.invalid', toAddresses: ['replies@inbound.invalid'], subject: 'Re: testing phase',
    bodyText: null, bodyHtml: null, inReplyTo: null, references: null,
    receivedAt: new Date('2026-09-14T10:09:19.000Z'), reason: 'no-threading-headers',
    rawPayload: realEvent(emailId),
  } })
}

test('a dry run fetches and resolves but writes nothing', async () => {
  const h = await setup()
  await retained(h, 'u1', 'in-r1')
  h.receiving.messages['in-r1'] = { headers: { 'in-reply-to': '<ours-resend@app.invalid>' }, text: 'body', html: null }

  const results = await h.load<Reprocess>('lib/server/inboundReprocess.js').reprocessUnmatchedInbound({ dryRun: true })

  assert.deepEqual(results, [{ id: 'u1', outcome: 'would-attach', matchedBy: 'in-reply-to/rfc', emailLogId: 'log-resend' }])
  assert.equal(h.prisma.leadReply.rows.length, 0)
  const row = h.prisma.unprocessedInboundEmail.rows[0]!
  assert.equal(row['reviewed'], false)
  assert.equal(row['bodyText'], null)
})

test('applying records the reply once and takes the row out of the queue', async () => {
  const h = await setup()
  await retained(h, 'u1', 'in-r1')
  await retained(h, 'u2', 'in-r2')
  h.receiving.messages['in-r1'] = { headers: { 'in-reply-to': '<ours-resend@app.invalid>' }, text: 'first', html: null }
  h.receiving.messages['in-r2'] = { headers: { 'in-reply-to': '<202609141032.brevo-assigned@smtp-relay.mailin.invalid>' }, text: 'second', html: null }
  const { reprocessUnmatchedInbound } = h.load<Reprocess>('lib/server/inboundReprocess.js')

  const results = await reprocessUnmatchedInbound({ dryRun: false })

  assert.deepEqual(results.map((r) => r.outcome), ['attached', 'attached'])
  assert.deepEqual(h.prisma.leadReply.rows.map((r) => r['emailLogId']).sort(), ['log-brevo', 'log-resend'])
  const reply = h.prisma.leadReply.rows.find((r) => r['providerMessageId'] === 'in-r1')!
  assert.equal(reply['bodyText'], 'first')
  assert.equal(new Date(reply['receivedAt'] as Date).toISOString(), '2026-09-14T10:09:19.000Z',
    'the reply keeps the time it actually arrived')
  for (const row of h.prisma.unprocessedInboundEmail.rows) {
    assert.equal(row['reviewed'], true)
    assert.equal(row['reviewedById'] ?? null, null, 'no person reviewed it')
    assert.ok(row['inReplyTo'], 'the real header should be recorded on the retained row')
  }
  assert.equal(h.prisma.lead.rows[0]!['stage'], 'REPLIED')

  // Running again finds nothing to do and duplicates nothing.
  const again = await reprocessUnmatchedInbound({ dryRun: false })
  assert.deepEqual(again, [])
  assert.equal(h.prisma.leadReply.rows.length, 2)
  assert.equal(h.prisma.notification.rows.filter((n) => n['type'] === 'NEW_REPLY').length, 4,
    'owner and admin are each told once per reply')
})

test('a row that still does not match is refreshed and stays in the queue', async () => {
  const h = await setup()
  await retained(h, 'u1', 'in-r1')
  h.receiving.messages['in-r1'] = { headers: { 'in-reply-to': '<not-ours@elsewhere.invalid>' }, text: 'mystery', html: null }

  const results = await h.load<Reprocess>('lib/server/inboundReprocess.js').reprocessUnmatchedInbound({ dryRun: false })

  assert.deepEqual(results, [{ id: 'u1', outcome: 'still-unmatched', reason: 'no-matching-message' }])
  const row = h.prisma.unprocessedInboundEmail.rows[0]!
  assert.equal(row['reviewed'], false)
  assert.equal(row['reason'], 'no-matching-message')
  assert.equal(row['bodyText'], 'mystery')
  assert.equal(h.prisma.leadReply.rows.length, 0)
})

test('a failed fetch during reprocessing writes nothing', async () => {
  const h = await setup()
  await retained(h, 'u1', 'in-r1')
  h.receiving.failure = 'restricted-key'

  const results = await h.load<Reprocess>('lib/server/inboundReprocess.js').reprocessUnmatchedInbound({ dryRun: false })

  assert.deepEqual(results, [{ id: 'u1', outcome: 'fetch-failed', reason: 'restricted-key', status: undefined }])
  assert.equal(h.prisma.unprocessedInboundEmail.rows[0]!['reason'], 'no-threading-headers')
  assert.equal(h.prisma.leadReply.rows.length, 0)
})
