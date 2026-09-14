/**
 * How an inbound reply finds the message it answers.
 *
 * The bug these pin down: the two providers do not mean the same thing by
 * "message id". Brevo's send API returns the real RFC Message-ID, which is
 * exactly what a reply's `In-Reply-To` header contains, so matching the stored
 * `providerMessageId` against that header works. Resend returns its own API
 * UUID, which is *not* the Message-ID it stamps on the outgoing mail — so a
 * reply to anything sent through Resend could never match, and the webhook
 * discarded it as an unresolved conversation. Replies simply never appeared.
 *
 * Resolution is now three strategies, tried in order, each narrower than a
 * guess:
 *
 *   1. `In-Reply-To`  → the exact message we sent            (works for Brevo)
 *   2. `References`   → any message in the thread we sent    (deeper threads)
 *   3. the sender account the reply was delivered **to**     (works for Resend)
 *
 * Strategy 3 is the one that needs justification. Matching on the reply's from
 * address alone would be unsafe: two members of one workspace may each own a
 * lead with the same address, and attributing the conversation to the wrong one
 * mixes two people's pipelines. What makes it safe is that the recipient side is
 * used first — the address the reply arrived at belongs to exactly one sender
 * account, and therefore to exactly one owner, brand and workspace. Only inside
 * that set is a lead matched by address.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'

import { createHarness, seedBasics, type Harness } from './helpers/service-harness'

type InboundRoute = typeof import('../../app/api/webhooks/inbound/route')

/** Resend's inbound events are Svix-signed; development accepts without a secret. */
function devMode() {
  // Cast: NODE_ENV is typed readonly, and the dev signature bypass is what is
  // under test here.
  ;(process.env as Record<string, string>).NODE_ENV = 'development'
  delete process.env.RESEND_INBOUND_WEBHOOK_SECRET
  delete process.env.RESEND_WEBHOOK_SECRET
}

function inbound(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/webhooks/inbound', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  })
}

const RFC_ID = 'abc123.20260914@smtp-relay.sendinblue.com'
const RESEND_UUID = '4ef9a417-02e9-4d39-ad75-9611e0fcb92a'

async function setup(providerMessageId: string | null): Promise<Harness> {
  devMode()
  const h = createHarness()
  await seedBasics(h.prisma)
  // seedBasics gives owner1 sender `snd1` in brand1, and lead1 in brand1.
  await h.prisma.lead.update({
    where: { id: 'lead1' },
    data: { normalizedEmail: 'lea.dee@example.com', ownerId: 'owner1' },
  })
  await h.prisma.emailLog.create({
    data: {
      id: 'log1',
      workspaceId: 'ws1',
      brandId: 'brand1',
      leadId: 'lead1',
      ownerId: 'owner1',
      sentById: 'owner1',
      senderAccountId: 'snd1',
      to: 'lea.dee@example.com',
      subject: 'Intro',
      status: 'SENT',
      providerMessageId,
    },
  })
  return h
}

const payload = (headers: Record<string, string>, extra: Record<string, unknown> = {}) => ({
  type: 'email.received',
  created_at: new Date().toISOString(),
  data: {
    email_id: 'inbound-1',
    from: 'Lea Dee <lea.dee@example.com>',
    to: ['owner-sender@example.com'],
    subject: 'Re: Intro',
    headers,
    ...extra,
  },
})

// ── strategy 1: In-Reply-To, the Brevo case ─────────────────────────────────

test('a Brevo-style RFC Message-ID matches through In-Reply-To', async () => {
  const h = await setup(RFC_ID)
  const route = h.load<InboundRoute>('app/api/webhooks/inbound/route.js')

  // Mail clients wrap the id in angle brackets; storage strips and lowercases.
  const res = await route.POST(inbound(payload({ 'in-reply-to': `<${RFC_ID.toUpperCase()}>` })))
  const body = await res.json()

  assert.equal(res.status, 200)
  assert.ok(!body.unmatched, 'the reply was discarded as unresolved')
  assert.equal(h.prisma.leadReply.rows.length, 1, 'the reply was not stored')
  assert.equal(h.prisma.leadReply.rows[0]!['leadId'], 'lead1')
})

// ── strategy 3: the Resend case that used to be dropped ─────────────────────

test('a Resend-style API UUID still resolves, through the receiving sender account', async () => {
  // Exactly the production situation: what we stored is Resend's UUID, and the
  // reply's In-Reply-To is the real Message-ID, which we never saw.
  const h = await setup(RESEND_UUID)
  const route = h.load<InboundRoute>('app/api/webhooks/inbound/route.js')

  const res = await route.POST(inbound(payload({ 'in-reply-to': '<some-real-message-id@resend.dev>' })))
  const body = await res.json()

  assert.equal(res.status, 200)
  assert.ok(!body.unmatched, 'the Resend reply was dropped — this is the reported bug')
  assert.equal(h.prisma.leadReply.rows.length, 1)
  assert.equal(h.prisma.leadReply.rows[0]!['leadId'], 'lead1')
})

test('a reply with no threading headers at all still resolves by sender account', async () => {
  const h = await setup(RESEND_UUID)
  const route = h.load<InboundRoute>('app/api/webhooks/inbound/route.js')

  const res = await route.POST(inbound(payload({})))
  assert.equal(res.status, 200)
  assert.equal(h.prisma.leadReply.rows.length, 1)
})

// ── strategy 2: References ──────────────────────────────────────────────────

test('References resolves a deeper thread when In-Reply-To points elsewhere', async () => {
  const h = await setup(RFC_ID)
  const route = h.load<InboundRoute>('app/api/webhooks/inbound/route.js')

  const res = await route.POST(inbound(payload({
    'in-reply-to': '<a-message-we-did-not-send@elsewhere.example>',
    references: `<older@elsewhere.example> <${RFC_ID}>`,
  })))
  assert.equal(res.status, 200)
  assert.equal(h.prisma.leadReply.rows.length, 1)
})

// ── the boundary the fallback must not cross ────────────────────────────────

test('a reply delivered to an unknown address is never attributed by guesswork', async () => {
  const h = await setup(RESEND_UUID)
  const route = h.load<InboundRoute>('app/api/webhooks/inbound/route.js')

  // Same lead address, but the reply arrived at an address that is not one of
  // our sender accounts. With nothing to pin the owner to, it must stay
  // unmatched rather than being attached to a plausible-looking conversation.
  const res = await route.POST(inbound({
    type: 'email.received',
    created_at: new Date().toISOString(),
    data: {
      email_id: 'inbound-2',
      from: 'lea.dee@example.com',
      to: ['not-one-of-ours@example.com'],
      subject: 'Re: Intro',
      headers: {},
    },
  }))
  const body = await res.json()
  assert.equal(body.unmatched, true, 'an unresolvable reply must not be attributed')
  assert.equal(h.prisma.leadReply.rows.length, 0)
})

test('a sender account cannot pull in another owner’s lead with the same address', async () => {
  const h = await setup(RESEND_UUID)
  // A second member owns a lead with the identical address, in the same brand.
  await h.prisma.lead.create({
    data: {
      id: 'lead-other', brandId: 'brand1', workspaceId: 'ws1', ownerId: 'admin1',
      firstName: 'Lea', lastName: 'Dee', email: 'lea.dee@example.com',
      normalizedEmail: 'lea.dee@example.com', company: 'Dee Ltd',
    },
  })
  const route = h.load<InboundRoute>('app/api/webhooks/inbound/route.js')

  await route.POST(inbound(payload({})))
  assert.equal(h.prisma.leadReply.rows.length, 1)
  assert.equal(
    h.prisma.leadReply.rows[0]!['leadId'],
    'lead1',
    'the reply was attached to the wrong member’s lead',
  )
})

test('non-reply events are ignored and nothing is written', async () => {
  const h = await setup(RFC_ID)
  const route = h.load<InboundRoute>('app/api/webhooks/inbound/route.js')
  const res = await route.POST(inbound({ type: 'email.delivered', data: {} }))
  assert.equal((await res.json()).skipped, true)
  assert.equal(h.prisma.leadReply.rows.length, 0)
})

// ── the notification a reply must raise ─────────────────────────────────────

test('a stored reply notifies the owner and every admin, once', async () => {
  const h = await setup(RESEND_UUID)
  const route = h.load<InboundRoute>('app/api/webhooks/inbound/route.js')

  await route.POST(inbound(payload({})))

  const notes = h.prisma.notification.rows.filter((n) => n['type'] === 'NEW_REPLY')
  assert.ok(notes.length >= 1, 'a reply raised no notification — the bell stays empty')
  // owner1 owns the lead; admin1 is the workspace admin and gets their own copy
  // so read state is per person.
  const recipients = notes.map((n) => n['userId']).sort()
  assert.deepEqual(recipients, ['admin1', 'owner1'])
  for (const note of notes) {
    assert.equal(note['workspaceId'], 'ws1', 'a notification escaped its workspace')
    assert.equal(note['read'], false, 'a new notification must start unread')
    assert.equal(note['href'], '/replies')
  }

  // A redelivered webhook must not raise a second copy.
  const before = h.prisma.notification.rows.length
  await route.POST(inbound(payload({})))
  assert.equal(h.prisma.notification.rows.length, before, 'a duplicate webhook notified twice')
})

test('an unmatched reply raises no notification at all', async () => {
  const h = await setup(RESEND_UUID)
  const route = h.load<InboundRoute>('app/api/webhooks/inbound/route.js')
  await route.POST(inbound({
    type: 'email.received',
    created_at: new Date().toISOString(),
    data: { email_id: 'x', from: 'lea.dee@example.com', to: ['nobody@example.com'], headers: {} },
  }))
  assert.equal(h.prisma.notification.rows.length, 0)
})
