/**
 * Reply matching by a per-message token in the Reply-To address.
 *
 * Verified against production mail: both Brevo and Resend replace the
 * `Message-ID` we set — replies came back with `In-Reply-To` values under
 * `email.amazonses.com` and `smtp-relay.sendinblue.com`, neither of which we
 * ever see at send time — so `rfcMessageId` matched nothing. A reply is always
 * sent *to* the Reply-To, so each message now carries its own
 * `replies+<token>@domain` address, and the token is looked up first.
 */
import test, { afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'

import { createHarness, seedBasics, type Harness } from './helpers/service-harness'
import {
  extractReplyTokens,
  generateReplyToken,
  inboundReplyAddressForToken,
  REPLY_TOKEN_LENGTH,
} from '@/lib/email/replyAddress'

const env = process.env as Record<string, string | undefined>
const REPLY = 'replies@tetramagnet.invalid'

afterEach(() => {
  delete env.INBOUND_REPLY_ADDRESS
  delete env.INBOUND_EMAIL_ADDRESS
})

// ── the address ─────────────────────────────────────────────────────────────

test('tokens are 16 lowercase alphanumerics and do not repeat', () => {
  const seen = new Set<string>()
  for (let i = 0; i < 2000; i++) {
    const token = generateReplyToken()
    assert.match(token, /^[a-z0-9]{16}$/)
    seen.add(token)
  }
  assert.equal(REPLY_TOKEN_LENGTH, 16)
  assert.equal(seen.size, 2000)
})

test('the per-message Reply-To is replies+<token>@ the configured domain', () => {
  env.INBOUND_REPLY_ADDRESS = REPLY
  assert.equal(inboundReplyAddressForToken('abcdefgh12345678'), 'replies+abcdefgh12345678@tetramagnet.invalid')
})

test('the legacy variable name still works', () => {
  env.INBOUND_EMAIL_ADDRESS = REPLY
  assert.equal(inboundReplyAddressForToken('abcdefgh12345678'), 'replies+abcdefgh12345678@tetramagnet.invalid')
})

test('without a usable token or configuration it falls back rather than inventing an address', () => {
  assert.equal(inboundReplyAddressForToken('abcdefgh12345678'), undefined, 'nothing configured → no Reply-To')
  env.INBOUND_REPLY_ADDRESS = REPLY
  assert.equal(inboundReplyAddressForToken(null), REPLY)
  assert.equal(inboundReplyAddressForToken('too-short'), REPLY)
  assert.equal(inboundReplyAddressForToken('ABCDEFGH12345678'), REPLY, 'a token must be the lowercase form')
  env.INBOUND_REPLY_ADDRESS = 'replies+inbound@tetramagnet.invalid'
  assert.equal(inboundReplyAddressForToken('abcdefgh12345678'), 'replies+inbound@tetramagnet.invalid',
    'an address that already has a sub-address cannot take a second')
})

test('tokens are extracted only from sub-addresses of the configured reply address', () => {
  env.INBOUND_REPLY_ADDRESS = REPLY
  const tokens = extractReplyTokens([
    'replies+aaaaaaaaaaaaaaaa@tetramagnet.invalid',
    'Our Team <REPLIES+bbbbbbbbbbbbbbbb@TetraMagnet.invalid>', // display name, upper case
    'replies+aaaaaaaaaaaaaaaa@tetramagnet.invalid',             // duplicate
    'sales+cccccccccccccccc@tetramagnet.invalid',               // different local part
    'replies+dddddddddddddddd@elsewhere.invalid',               // different domain
    'replies+short@tetramagnet.invalid',                        // not a token
    'replies@tetramagnet.invalid',                              // the plain address
    42,
  ])
  assert.deepEqual(tokens, ['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb'])
})

test('nothing is extracted when no reply address is configured', () => {
  assert.deepEqual(extractReplyTokens(['replies+aaaaaaaaaaaaaaaa@tetramagnet.invalid']), [])
})

// ── sending ─────────────────────────────────────────────────────────────────

const send = (h: Harness, key: string) =>
  h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js').dispatchOutreach({
    brandId: 'brand1', workspaceId: 'ws1', ownerId: 'owner1', leadId: 'lead1', senderAccountId: 'snd1',
    subject: 'Hello', body: 'Body', source: 'MANUAL' as never, idempotencyKey: key,
  })

test('a send stores its token and hands the provider the matching Reply-To', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  env.INBOUND_REPLY_ADDRESS = REPLY

  const result = await send(h, 'k1')

  assert.equal(result.ok, true)
  const log = h.prisma.emailLog.rows.find((r) => r['id'] === result.emailLogId)!
  const token = log['replyToken'] as string
  assert.match(token, /^[a-z0-9]{16}$/, 'the EmailLog must carry the token')
  assert.equal(h.provider.calls[0]!.replyTo, `replies+${token}@tetramagnet.invalid`,
    'the provider must receive the per-message address, not the plain one')
})

test('two sends get two different tokens', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  env.INBOUND_REPLY_ADDRESS = REPLY
  await send(h, 'k1')
  await send(h, 'k2')
  const tokens = h.prisma.emailLog.rows.map((r) => r['replyToken'])
  assert.equal(new Set(tokens).size, 2)
})

test('a rejected send still records its token, so a reply to it is recognisable', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  env.INBOUND_REPLY_ADDRESS = REPLY
  h.provider.behaviour = 'timeout' // ambiguous: the message may have gone out
  await send(h, 'k1')
  assert.match(h.prisma.emailLog.rows[0]!['replyToken'] as string, /^[a-z0-9]{16}$/)
})

// ── inbound matching ────────────────────────────────────────────────────────

type InboundRoute = typeof import('../../app/api/webhooks/inbound/route')

async function inboundSetup(): Promise<Harness> {
  ;(process.env as Record<string, string>).NODE_ENV = 'development'
  delete env.RESEND_INBOUND_WEBHOOK_SECRET
  delete env.RESEND_WEBHOOK_SECRET
  env.INBOUND_REPLY_ADDRESS = REPLY
  const h = createHarness()
  await h.prisma.workspace.create({ data: { id: 'ws1', name: 'W', timezone: 'UTC', emailProvider: 'auto' } })
  await h.prisma.brand.create({ data: { id: 'brand1', workspaceId: 'ws1', name: 'B', slug: 'b' } })
  await h.prisma.user.create({ data: { id: 'owner1', name: 'O', email: 'o@example.invalid', role: 'USER', workspaceId: 'ws1' } })
  await h.prisma.lead.create({ data: { id: 'lead1', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1', firstName: 'L', lastName: 'D', email: 'lea@example.invalid', normalizedEmail: 'lea@example.invalid', company: 'A' } })
  for (const [id, token, rfc] of [
    ['log-a', 'aaaaaaaaaaaaaaaa', 'msg-a@app.invalid'],
    ['log-b', 'bbbbbbbbbbbbbbbb', 'msg-b@app.invalid'],
  ] as const) {
    await h.prisma.emailLog.create({ data: {
      id, workspaceId: 'ws1', brandId: 'brand1', leadId: 'lead1', ownerId: 'owner1', sentById: 'owner1',
      to: 'lea@example.invalid', subject: 's', body: 'b', status: 'SENT', provider: 'resend',
      rfcMessageId: rfc, replyToken: token,
    } })
  }
  return h
}

/** A real-shaped `email.received` event: no headers, recipients in `to` and `received_for`. */
const event = (emailId: string, to: string[], receivedFor = to) => ({
  type: 'email.received',
  created_at: '2026-09-15T09:00:00.000Z',
  data: { email_id: emailId, from: 'Lea <lea@example.invalid>', to, cc: [], bcc: [], received_for: receivedFor, subject: 'Re: s', message_id: '<x@gmail.invalid>', attachments: [] },
})

const post = async (h: Harness, body: unknown) => {
  const route = h.load<InboundRoute>('app/api/webhooks/inbound/route.js')
  const res = await route.POST(new NextRequest('http://localhost/api/webhooks/inbound', {
    method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
  }))
  return res.json()
}

test('a reply to replies+<token>@ resolves to that exact message', async () => {
  const h = await inboundSetup()
  h.receiving.messages['in-1'] = {
    // Exactly what production mail looked like: the provider-assigned id, not ours.
    headers: { 'in-reply-to': '<0100019a-ses-assigned@email.amazonses.invalid>' },
    text: 'Yes please', html: null,
  }
  const res = await post(h, event('in-1', ['replies+bbbbbbbbbbbbbbbb@tetramagnet.invalid']))
  assert.ok(!res.unmatched, JSON.stringify(res))
  const reply = h.prisma.leadReply.rows[0]!
  assert.equal(reply['emailLogId'], 'log-b')
  assert.equal(reply['bodyText'], 'Yes please')
})

test('the token wins over a conflicting In-Reply-To', async () => {
  const h = await inboundSetup()
  h.receiving.messages['in-2'] = { headers: { 'in-reply-to': '<msg-a@app.invalid>' }, text: 'x', html: null }
  await post(h, event('in-2', ['replies+bbbbbbbbbbbbbbbb@tetramagnet.invalid']))
  assert.equal(h.prisma.leadReply.rows[0]!['emailLogId'], 'log-b', 'token matching must run first')
})

test('the token is found in received_for when To shows only the plain address', async () => {
  const h = await inboundSetup()
  h.receiving.messages['in-3'] = { headers: {}, text: 'x', html: null }
  await post(h, event('in-3', [REPLY], ['replies+aaaaaaaaaaaaaaaa@tetramagnet.invalid']))
  assert.equal(h.prisma.leadReply.rows[0]!['emailLogId'], 'log-a')
})

test('the token is read from the fetched To header too', async () => {
  const h = await inboundSetup()
  h.receiving.messages['in-4'] = { headers: { to: 'Team <replies+aaaaaaaaaaaaaaaa@tetramagnet.invalid>, other@x.invalid' }, text: 'x', html: null }
  await post(h, event('in-4', [REPLY], []))
  assert.equal(h.prisma.leadReply.rows[0]!['emailLogId'], 'log-a')
})

test('a token match does not depend on the received-email fetch succeeding', async () => {
  const h = await inboundSetup()
  h.receiving.failure = 'restricted-key'
  const res = await post(h, event('in-5', ['replies+aaaaaaaaaaaaaaaa@tetramagnet.invalid']))
  assert.ok(!res.unmatched, 'the reply must still be attributed from the recipient list alone')
  assert.equal(h.prisma.leadReply.rows[0]!['emailLogId'], 'log-a')
})

test('an unknown token falls through to In-Reply-To matching', async () => {
  const h = await inboundSetup()
  h.receiving.messages['in-6'] = { headers: { 'in-reply-to': '<msg-a@app.invalid>' }, text: 'x', html: null }
  const res = await post(h, event('in-6', ['replies+zzzzzzzzzzzzzzzz@tetramagnet.invalid']))
  assert.ok(!res.unmatched)
  assert.equal(h.prisma.leadReply.rows[0]!['emailLogId'], 'log-a')
})

test('an unknown token with no usable headers is retained, not guessed', async () => {
  const h = await inboundSetup()
  h.receiving.messages['in-7'] = { headers: {}, text: 'x', html: null }
  const res = await post(h, event('in-7', ['replies+zzzzzzzzzzzzzzzz@tetramagnet.invalid']))
  assert.equal(res.unmatched, true)
  assert.equal(res.reason, 'no-matching-message')
  assert.equal(h.prisma.leadReply.rows.length, 0)
  assert.equal(h.prisma.unprocessedInboundEmail.rows.length, 1)
})

test('two different known tokens are ambiguous and do not pick one', async () => {
  const h = await inboundSetup()
  h.receiving.messages['in-8'] = { headers: {}, text: 'x', html: null }
  const res = await post(h, event('in-8', [
    'replies+aaaaaaaaaaaaaaaa@tetramagnet.invalid',
    'replies+bbbbbbbbbbbbbbbb@tetramagnet.invalid',
  ]))
  assert.equal(res.unmatched, true, 'a reply naming two conversations must not be attributed to either')
  assert.equal(h.prisma.leadReply.rows.length, 0)
})

test('a +token on some other domain is ignored', async () => {
  const h = await inboundSetup()
  h.receiving.messages['in-9'] = { headers: {}, text: 'x', html: null }
  const res = await post(h, event('in-9', ['replies+aaaaaaaaaaaaaaaa@attacker.invalid']))
  assert.equal(res.unmatched, true)
})

test('reprocessing a retained reply uses the token in its stored recipients', async () => {
  const h = await inboundSetup()
  await h.prisma.unprocessedInboundEmail.create({ data: {
    id: 'u1', provider: 'resend-inbound', providerInboundId: 'in-r', eventId: 'in-r',
    fromEmail: 'lea@example.invalid', toAddresses: ['replies+bbbbbbbbbbbbbbbb@tetramagnet.invalid'],
    subject: 'Re: s', bodyText: null, bodyHtml: null, inReplyTo: null, references: null,
    receivedAt: new Date('2026-09-15T09:00:00.000Z'), reason: 'no-matching-message', rawPayload: {},
  } })
  h.receiving.messages['in-r'] = { headers: { 'in-reply-to': '<ses-assigned@email.amazonses.invalid>' }, text: 'late', html: null }

  const results = await h.load<typeof import('@/lib/server/inboundReprocess')>('lib/server/inboundReprocess.js')
    .reprocessUnmatchedInbound({ dryRun: false })

  assert.deepEqual(results, [{ id: 'u1', outcome: 'attached', matchedBy: 'reply-token', emailLogId: 'log-b', created: true }])
})
