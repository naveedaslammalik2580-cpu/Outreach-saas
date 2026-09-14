/**
 * How an inbound reply finds the conversation it answers.
 *
 * Every outbound message shares one common Reply-To, so the address an answer
 * arrives at carries no information about whose conversation it is. All identity
 * comes from the threading headers matched against `EmailLog.rfcMessageId` — an
 * identifier we mint ourselves before sending, so it does not depend on which
 * provider delivered the message.
 *
 * Resolution order, and nothing else:
 *
 *   1. `In-Reply-To`  → `rfcMessageId`
 *   2. `References`   → `rfcMessageId`, walked from the end so the *most
 *                       precise* referenced message wins rather than our newest row
 *   3. `In-Reply-To`/`References` → `providerMessageId`, for **Brevo** rows only
 *      (where that value is the Message-ID Brevo put on the wire), and only when
 *      exactly one row carries it
 *   4. unmatched → retained for review
 *
 * There is deliberately no step that looks at an address. The previous
 * sender-account fallback is gone: under a common Reply-To it could not work,
 * and it could attribute a reply to the wrong tenant. Several tests below exist
 * purely to stop it coming back.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'

import { createHarness, type Harness } from './helpers/service-harness'

type InboundRoute = typeof import('../../app/api/webhooks/inbound/route')

/** The one address every user's outbound mail replies to. */
const COMMON_INBOUND = 'inbound@reply-domain.invalid'

function devMode() {
  ;(process.env as Record<string, string>).NODE_ENV = 'development'
  delete process.env.RESEND_INBOUND_WEBHOOK_SECRET
  delete process.env.RESEND_WEBHOOK_SECRET
}

const inbound = (body: unknown) =>
  new NextRequest('http://localhost/api/webhooks/inbound', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  })

/** An inbound reply, by default delivered to the one common address. */
function reply(opts: {
  emailId: string
  from: string
  inReplyTo?: string
  references?: string
  to?: string[]
}) {
  const headers: Record<string, string> = {}
  if (opts.inReplyTo) headers['in-reply-to'] = opts.inReplyTo
  if (opts.references) headers.references = opts.references
  return {
    type: 'email.received',
    created_at: new Date().toISOString(),
    data: {
      email_id: opts.emailId,
      from: opts.from,
      to: opts.to ?? [COMMON_INBOUND],
      subject: 'Re: hello',
      headers,
    },
  }
}

/**
 * Workspace A with three members, each owning one lead and one sent message,
 * plus a separate workspace B. Every message carries its own `rfcMessageId`.
 */
async function setup(): Promise<Harness> {
  devMode()
  const h = createHarness()
  for (const ws of ['wsA', 'wsB']) {
    await h.prisma.workspace.create({ data: { id: ws, name: ws, timezone: 'UTC', emailProvider: 'auto' } })
    await h.prisma.brand.create({ data: { id: `brand-${ws}`, workspaceId: ws, name: ws, slug: ws.toLowerCase() } })
  }
  await h.prisma.user.create({ data: { id: 'adminA', name: 'Admin A', email: 'admin-a@example.invalid', role: 'ADMIN', workspaceId: 'wsA' } })

  const members: Array<[string, string, string]> = [
    ['a', 'wsA', 'lead-a@example.invalid'],
    ['b', 'wsA', 'lead-b@example.invalid'],
    ['c', 'wsA', 'lead-c@example.invalid'],
    ['b1', 'wsB', 'lead-b1@example.invalid'],
  ]
  for (const [id, ws, leadEmail] of members) {
    await h.prisma.user.create({ data: { id: `user-${id}`, name: `User ${id}`, email: `${id}@example.invalid`, role: 'USER', workspaceId: ws } })
    await h.prisma.senderAccount.create({ data: { id: `snd-${id}`, workspaceId: ws, brandId: `brand-${ws}`, ownerId: `user-${id}`, email: `user${id}@domain.invalid`, name: `User ${id}`, isActive: true, warmupStatus: 'COLD', dailyLimit: 50, dailySent: 0 } })
    await h.prisma.lead.create({ data: { id: `lead-${id}`, workspaceId: ws, brandId: `brand-${ws}`, ownerId: `user-${id}`, firstName: 'Lead', lastName: id, email: leadEmail, normalizedEmail: leadEmail, company: 'Acme' } })
    await h.prisma.emailLog.create({ data: {
      id: `log-${id}`, workspaceId: ws, brandId: `brand-${ws}`, leadId: `lead-${id}`,
      ownerId: `user-${id}`, sentById: `user-${id}`, senderAccountId: `snd-${id}`,
      to: leadEmail, subject: 'hello', status: 'SENT', provider: 'resend',
      providerMessageId: `resend-uuid-${id}`, rfcMessageId: `msg-${id}@app.invalid`,
    } })
  }
  return h
}

const post = async (h: Harness, body: unknown) => {
  const route = h.load<InboundRoute>('app/api/webhooks/inbound/route.js')
  const res = await route.POST(inbound(body))
  return { status: res.status, body: await res.json() }
}

// ── the multi-user scenario, one common inbound address ─────────────────────

test('three users sharing one inbound address each get their own reply', async () => {
  const h = await setup()

  for (const who of ['a', 'b', 'c']) {
    const res = await post(h, reply({
      emailId: `in-${who}`,
      from: `lead-${who}@example.invalid`,
      inReplyTo: `<msg-${who}@app.invalid>`,
    }))
    assert.equal(res.status, 200)
    assert.ok(!res.body.unmatched, `the reply for ${who} did not resolve`)
  }

  const replies = h.prisma.leadReply.rows
  assert.equal(replies.length, 3)
  for (const who of ['a', 'b', 'c']) {
    const row = replies.find((r) => r['leadId'] === `lead-${who}`)
    assert.ok(row, `no reply stored against lead-${who}`)
    assert.equal(row!['emailLogId'], `log-${who}`, 'attached to the wrong message')
    assert.equal(row!['workspaceId'], 'wsA')
  }
})

test('the inbound To address plays no part in attribution', async () => {
  const h = await setup()
  // Delivered to an address belonging to nobody, and to another member's sender
  // address. Neither may change where the reply lands — only the identifier does.
  await post(h, reply({
    emailId: 'in-1',
    from: 'lead-a@example.invalid',
    inReplyTo: '<msg-a@app.invalid>',
    to: ['someone-else@nowhere.invalid', 'userb@domain.invalid'],
  }))
  assert.equal(h.prisma.leadReply.rows.length, 1)
  assert.equal(h.prisma.leadReply.rows[0]!['leadId'], 'lead-a', 'the To address influenced attribution')
})

test('two members owning the same lead address keep separate conversations', async () => {
  const h = await setup()
  const shared = 'john@example.invalid'
  for (const who of ['a', 'b']) {
    await h.prisma.lead.create({ data: { id: `lead-john-${who}`, workspaceId: 'wsA', brandId: 'brand-wsA', ownerId: `user-${who}`, firstName: 'John', lastName: who, email: shared, normalizedEmail: shared, company: 'Acme' } })
    await h.prisma.emailLog.create({ data: { id: `log-john-${who}`, workspaceId: 'wsA', brandId: 'brand-wsA', leadId: `lead-john-${who}`, ownerId: `user-${who}`, sentById: `user-${who}`, senderAccountId: `snd-${who}`, to: shared, subject: 'hi', status: 'SENT', provider: 'resend', rfcMessageId: `msg-john-${who}@app.invalid` } })
  }

  await post(h, reply({ emailId: 'in-john', from: shared, inReplyTo: '<msg-john-a@app.invalid>' }))

  assert.equal(h.prisma.leadReply.rows.length, 1)
  assert.equal(h.prisma.leadReply.rows[0]!['leadId'], 'lead-john-a', 'the reply went to the wrong member')
  assert.equal(h.prisma.leadReply.rows[0]!['emailLogId'], 'log-john-a')
})

// ── threading precision ─────────────────────────────────────────────────────

test('a reply to Tuesday is credited to Tuesday, not to Wednesday', async () => {
  const h = await setup()
  for (const [day, n] of [['mon', 1], ['tue', 2], ['wed', 3]] as const) {
    await h.prisma.emailLog.create({ data: {
      id: `log-${day}`, workspaceId: 'wsA', brandId: 'brand-wsA', leadId: 'lead-a',
      ownerId: 'user-a', sentById: 'user-a', senderAccountId: 'snd-a',
      to: 'lead-a@example.invalid', subject: day, status: 'SENT', provider: 'resend',
      campaignId: `camp-${day}`, rfcMessageId: `msg-${day}@app.invalid`,
      createdAt: new Date(2026, 8, n),
    } })
  }

  await post(h, reply({ emailId: 'in-tue', from: 'lead-a@example.invalid', inReplyTo: '<msg-tue@app.invalid>' }))

  assert.equal(h.prisma.leadReply.rows[0]!['emailLogId'], 'log-tue', 'credited to the wrong day')
  const tuesday = h.prisma.emailLog.rows.find((l) => l['id'] === 'log-tue')!
  assert.equal(tuesday['campaignId'], 'camp-tue', 'campaign attribution must follow the matched message')
  assert.ok(tuesday['repliedAt'], 'the matched message was not marked replied')
  assert.ok(!h.prisma.emailLog.rows.find((l) => l['id'] === 'log-wed')!['repliedAt'],
    "Wednesday's message must not be marked replied")
})

test('References picks the most precise referenced message, not the newest row', async () => {
  const h = await setup()
  for (const [day, n] of [['tue', 2], ['wed', 3]] as const) {
    await h.prisma.emailLog.create({ data: {
      id: `log-${day}`, workspaceId: 'wsA', brandId: 'brand-wsA', leadId: 'lead-a',
      ownerId: 'user-a', sentById: 'user-a', senderAccountId: 'snd-a',
      to: 'lead-a@example.invalid', subject: day, status: 'SENT', provider: 'resend',
      rfcMessageId: `msg-${day}@app.invalid`, createdAt: new Date(2026, 8, n),
    } })
  }
  // No In-Reply-To. References is oldest-first and ends at the answered message.
  await post(h, reply({
    emailId: 'in-ref',
    from: 'lead-a@example.invalid',
    references: '<msg-wed@app.invalid> <msg-tue@app.invalid>',
  }))
  assert.equal(h.prisma.leadReply.rows[0]!['emailLogId'], 'log-tue',
    'the last recognised reference must win, not the newest database row')
})

// ── legacy compatibility, narrowly scoped ───────────────────────────────────

test('a historical Brevo message still resolves through its provider id', async () => {
  const h = await setup()
  await h.prisma.emailLog.create({ data: {
    id: 'log-legacy', workspaceId: 'wsA', brandId: 'brand-wsA', leadId: 'lead-a',
    ownerId: 'user-a', sentById: 'user-a', senderAccountId: 'snd-a',
    to: 'lead-a@example.invalid', subject: 'old', status: 'SENT',
    // Sent before we minted our own identifier: Brevo's value is the real one.
    provider: 'brevo', providerMessageId: 'legacy@smtp-relay.invalid', rfcMessageId: null,
  } })

  await post(h, reply({ emailId: 'in-legacy', from: 'lead-a@example.invalid', inReplyTo: '<legacy@smtp-relay.invalid>' }))
  assert.equal(h.prisma.leadReply.rows[0]!['emailLogId'], 'log-legacy')
})

test('a historical Resend provider id is never matched', async () => {
  const h = await setup()
  // `resend-uuid-a` is stored on log-a, but it is an API UUID that could never
  // appear in a real reply header. The legacy path is Brevo-only by design.
  const res = await post(h, reply({ emailId: 'in-uuid', from: 'lead-a@example.invalid', inReplyTo: '<resend-uuid-a>' }))
  assert.equal(res.body.unmatched, true)
  assert.equal(h.prisma.leadReply.rows.length, 0)
})

// ── isolation ───────────────────────────────────────────────────────────────

test('an identifier from one workspace never writes into another', async () => {
  const h = await setup()
  await post(h, reply({ emailId: 'in-b1', from: 'lead-b1@example.invalid', inReplyTo: '<msg-b1@app.invalid>' }))
  const row = h.prisma.leadReply.rows[0]!
  assert.equal(row['workspaceId'], 'wsB')
  assert.equal(row['leadId'], 'lead-b1')
  assert.equal(h.prisma.leadReply.rows.filter((r) => r['workspaceId'] === 'wsA').length, 0)
})

// ── the removed fallback must stay removed ──────────────────────────────────

test('an unknown identifier is never resolved by address guessing', async () => {
  const h = await setup()
  // Everything an address-based fallback would key on is present and correct:
  // the from-address is a real lead of user A, and the message is delivered to
  // user A's own sender address. Only the identifier is unknown. The removed
  // sender-account fallback would have matched this. It must not.
  const res = await post(h, reply({
    emailId: 'in-guess',
    from: 'lead-a@example.invalid',
    to: ['usera@domain.invalid'],
    inReplyTo: '<not-one-of-ours@elsewhere.invalid>',
  }))

  assert.equal(res.body.unmatched, true, 'an unknown identifier was attributed by guessing')
  assert.equal(h.prisma.leadReply.rows.length, 0)
  assert.equal(h.prisma.notification.rows.length, 0)
  assert.ok(!h.prisma.lead.rows.find((l) => l['id'] === 'lead-a')!['repliedAt'])
})

test('a reply with no threading headers at all is not attributed', async () => {
  const h = await setup()
  // The message itself, as fetched from Resend, genuinely has no threading
  // headers. (A failed fetch is a different case: see headers-unavailable in
  // inbound-received-email-fetch.test.ts.)
  h.receiving.messages['in-bare'] = { headers: { subject: 'hello' }, text: 'hi', html: null }
  const res = await post(h, reply({ emailId: 'in-bare', from: 'lead-a@example.invalid' }))
  assert.equal(res.body.unmatched, true)
  assert.equal(res.body.reason, 'no-threading-headers')
  assert.equal(h.prisma.leadReply.rows.length, 0)
})

// ── unmatched retention and idempotency ─────────────────────────────────────

test('an unmatched reply is retained in full, and changes nothing else', async () => {
  const h = await setup()
  const res = await post(h, reply({
    emailId: 'in-keep',
    from: 'someone@elsewhere.invalid',
    inReplyTo: '<unknown@elsewhere.invalid>',
    references: '<older@elsewhere.invalid>',
  }))
  assert.equal(res.body.unmatched, true)

  const kept = h.prisma.unprocessedInboundEmail.rows
  assert.equal(kept.length, 1, 'the inbound message was discarded')
  const row = kept[0]!
  assert.equal(row['provider'], 'resend-inbound')
  assert.equal(row['providerInboundId'], 'in-keep')
  assert.equal(row['fromEmail'], 'someone@elsewhere.invalid')
  assert.deepEqual(row['toAddresses'], [COMMON_INBOUND])
  assert.equal(row['inReplyTo'], '<unknown@elsewhere.invalid>')
  assert.equal(row['references'], '<older@elsewhere.invalid>')
  assert.equal(row['reason'], 'no-matching-message')
  assert.ok(row['rawPayload'], 'the original payload must be kept for reprocessing')
  assert.equal(row['reviewed'], false)
  assert.equal(row['workspaceId'], null, 'an unmatched message must not be attributed')

  assert.equal(h.prisma.leadReply.rows.length, 0)
  assert.equal(h.prisma.notification.rows.length, 0)
  assert.ok(!h.prisma.lead.rows.some((l) => l['repliedAt']))
})

test('redelivering the same unmatched message stores exactly one row', async () => {
  const h = await setup()
  const event = reply({ emailId: 'in-retry', from: 'x@elsewhere.invalid', inReplyTo: '<unknown@elsewhere.invalid>' })
  for (let i = 0; i < 3; i++) await post(h, event)
  assert.equal(h.prisma.unprocessedInboundEmail.rows.length, 1, 'a webhook retry duplicated the record')
})

test('a matched reply still runs the full downstream behaviour', async () => {
  const h = await setup()
  await post(h, reply({ emailId: 'in-full', from: 'lead-a@example.invalid', inReplyTo: '<msg-a@app.invalid>' }))

  assert.equal(h.prisma.leadReply.rows.length, 1)
  const lead = h.prisma.lead.rows.find((l) => l['id'] === 'lead-a')!
  assert.ok(lead['repliedAt'], 'lead was not marked replied')
  assert.equal(lead['stage'], 'REPLIED')
  assert.equal(lead['replyHandled'], false)
  assert.equal(h.prisma.emailLog.rows.find((l) => l['id'] === 'log-a')!['status'], 'REPLIED')
  const notes = h.prisma.notification.rows.filter((n) => n['type'] === 'NEW_REPLY')
  assert.deepEqual(notes.map((n) => n['userId']).sort(), ['adminA', 'user-a'])
  assert.equal(h.prisma.unprocessedInboundEmail.rows.length, 0, 'a resolved reply must not be retained')
})

test('non-reply events are ignored and nothing is written', async () => {
  const h = await setup()
  const res = await post(h, { type: 'email.delivered', data: {} })
  assert.equal(res.body.skipped, true)
  assert.equal(h.prisma.leadReply.rows.length, 0)
  assert.equal(h.prisma.unprocessedInboundEmail.rows.length, 0)
})
