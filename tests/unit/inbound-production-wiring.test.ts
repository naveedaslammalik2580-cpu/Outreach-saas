/**
 * The production wiring around the inbound reply endpoint.
 *
 * The resolver itself is covered by `inbound-reply-resolution.test.ts`; this
 * file covers everything that has to be true for it to run safely in front of a
 * real provider:
 *
 *   - the endpoint is public but signed — a missing or wrong signature is
 *     rejected before any parsing or database work;
 *   - the receiving provider is Resend regardless of who *sent* the original, so
 *     a Brevo-sent conversation answered through the Resend inbound webhook must
 *     resolve exactly like a Resend-sent one;
 *   - a genuine reply stops everything still queued for that lead, including the
 *     standalone follow-ups that previously survived it;
 *   - marking a reply handled is a review action and controls no automation.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { NextRequest } from 'next/server'

import { createHarness, type Harness } from './helpers/service-harness'

type InboundRoute = typeof import('../../app/api/webhooks/inbound/route')

const SECRET_B64 = Buffer.from('inbound-test-signing-key-not-a-secret').toString('base64')

function prodMode(secret?: string) {
  ;(process.env as Record<string, string>).NODE_ENV = 'production'
  if (secret) process.env.RESEND_INBOUND_WEBHOOK_SECRET = secret
  else delete process.env.RESEND_INBOUND_WEBHOOK_SECRET
  delete process.env.RESEND_WEBHOOK_SECRET
}

function devMode() {
  ;(process.env as Record<string, string>).NODE_ENV = 'development'
  delete process.env.RESEND_INBOUND_WEBHOOK_SECRET
  delete process.env.RESEND_WEBHOOK_SECRET
}

/** A correctly Svix-signed request, as Resend sends them. */
function signed(body: unknown, secretB64: string): NextRequest {
  const raw = JSON.stringify(body)
  const id = 'msg_test'
  const ts = Math.floor(Date.now() / 1000).toString()
  const key = Buffer.from(secretB64, 'base64')
  const sig = crypto.createHmac('sha256', key).update(`${id}.${ts}.${raw}`).digest('base64')
  return new NextRequest('http://localhost/api/webhooks/inbound', {
    method: 'POST',
    body: raw,
    headers: {
      'content-type': 'application/json',
      'svix-id': id,
      'svix-timestamp': ts,
      'svix-signature': `v1,${sig}`,
    },
  })
}

function unsigned(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/webhooks/inbound', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  })
}

const event = (o: { emailId: string; from: string; inReplyTo?: string }) => ({
  type: 'email.received',
  created_at: new Date().toISOString(),
  data: {
    email_id: o.emailId,
    from: o.from,
    // The one common address, the same for every user and every workspace.
    to: ['replies@inbound.invalid'],
    subject: 'Re: hello',
    headers: o.inReplyTo ? { 'in-reply-to': o.inReplyTo } : {},
  },
})

/** One workspace, one member, one lead, and a message per provider. */
async function setup(): Promise<Harness> {
  const h = createHarness()
  await h.prisma.workspace.create({ data: { id: 'ws1', name: 'WS', timezone: 'UTC', emailProvider: 'auto' } })
  await h.prisma.brand.create({ data: { id: 'brand1', workspaceId: 'ws1', name: 'B', slug: 'b' } })
  await h.prisma.user.create({ data: { id: 'admin1', name: 'Admin', email: 'admin@example.invalid', role: 'ADMIN', workspaceId: 'ws1' } })
  await h.prisma.user.create({ data: { id: 'owner1', name: 'Owner', email: 'owner@example.invalid', role: 'USER', workspaceId: 'ws1' } })
  await h.prisma.senderAccount.create({ data: { id: 'snd1', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1', email: 'owner@domain.invalid', name: 'Owner', isActive: true, warmupStatus: 'COLD', dailyLimit: 50, dailySent: 0 } })
  await h.prisma.lead.create({ data: { id: 'lead1', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1', firstName: 'Lea', lastName: 'Dee', email: 'lea@example.invalid', normalizedEmail: 'lea@example.invalid', company: 'Acme' } })

  // Two outbound messages for the same lead: one sent through each provider.
  // Both carry an identifier we minted, which is the point — the sending
  // provider must not affect how the reply resolves.
  for (const provider of ['brevo', 'resend']) {
    await h.prisma.emailLog.create({ data: {
      id: `log-${provider}`, workspaceId: 'ws1', brandId: 'brand1', leadId: 'lead1',
      ownerId: 'owner1', sentById: 'owner1', senderAccountId: 'snd1',
      to: 'lea@example.invalid', subject: 'hello', body: 'b', status: 'SENT',
      provider, providerMessageId: `${provider}-provider-id`,
      rfcMessageId: `msg-${provider}@app.invalid`,
    } })
  }
  return h
}

const call = async (h: Harness, req: NextRequest) => {
  const route = h.load<InboundRoute>('app/api/webhooks/inbound/route.js')
  const res = await route.POST(req)
  return { status: res.status, body: await res.json().catch(() => null) }
}

// ── signature handling ──────────────────────────────────────────────────────

test('a correctly signed event is accepted in production', async () => {
  const h = await setup()
  prodMode(SECRET_B64)
  const res = await call(h, signed(event({ emailId: 'in-1', from: 'lea@example.invalid', inReplyTo: '<msg-brevo@app.invalid>' }), SECRET_B64))
  assert.equal(res.status, 200)
  assert.equal(h.prisma.leadReply.rows.length, 1)
})

test('a missing signature is rejected before anything is written', async () => {
  const h = await setup()
  prodMode(SECRET_B64)
  const res = await call(h, unsigned(event({ emailId: 'in-2', from: 'lea@example.invalid', inReplyTo: '<msg-brevo@app.invalid>' })))
  assert.equal(res.status, 401)
  assert.equal(h.prisma.leadReply.rows.length, 0, 'an unsigned request reached the database')
  assert.equal(h.prisma.unprocessedInboundEmail.rows.length, 0)
})

test('an invalid signature is rejected', async () => {
  const h = await setup()
  prodMode(SECRET_B64)
  // Signed with a different key than the endpoint is configured with.
  const wrong = Buffer.from('a-completely-different-key').toString('base64')
  const res = await call(h, signed(event({ emailId: 'in-3', from: 'lea@example.invalid', inReplyTo: '<msg-brevo@app.invalid>' }), wrong))
  assert.equal(res.status, 401)
  assert.equal(h.prisma.leadReply.rows.length, 0)
})

test('production refuses everything when no inbound secret is configured', async () => {
  const h = await setup()
  prodMode() // no secret at all
  const res = await call(h, signed(event({ emailId: 'in-4', from: 'lea@example.invalid', inReplyTo: '<msg-brevo@app.invalid>' }), SECRET_B64))
  assert.equal(res.status, 401, 'an unconfigured production endpoint must not accept events')
})

test('a duplicate signed event returns 2xx without writing twice', async () => {
  const h = await setup()
  prodMode(SECRET_B64)
  const payload = event({ emailId: 'in-dup', from: 'lea@example.invalid', inReplyTo: '<msg-brevo@app.invalid>' })
  const first = await call(h, signed(payload, SECRET_B64))
  const second = await call(h, signed(payload, SECRET_B64))
  assert.equal(first.status, 200)
  assert.equal(second.status, 200, 'a redelivery must be acknowledged, not errored')
  assert.equal(h.prisma.leadReply.rows.length, 1, 'a redelivery created a second reply')
})

// ── the provider that sent must not affect the reply ────────────────────────

test('a Brevo-sent conversation resolves through the Resend inbound webhook', async () => {
  const h = await setup()
  devMode()
  const res = await call(h, unsigned(event({ emailId: 'in-b', from: 'lea@example.invalid', inReplyTo: '<msg-brevo@app.invalid>' })))
  assert.equal(res.status, 200)
  const row = h.prisma.leadReply.rows[0]!
  assert.equal(row['emailLogId'], 'log-brevo', 'the Brevo-sent message was not matched')
  assert.equal(row['workspaceId'], 'ws1')
  assert.equal(row['brandId'], 'brand1')
  assert.equal(row['leadId'], 'lead1')
})

test('a Resend-sent conversation resolves identically', async () => {
  const h = await setup()
  devMode()
  await call(h, unsigned(event({ emailId: 'in-r', from: 'lea@example.invalid', inReplyTo: '<msg-resend@app.invalid>' })))
  const row = h.prisma.leadReply.rows[0]!
  assert.equal(row['emailLogId'], 'log-resend')
  assert.equal(row['workspaceId'], 'ws1')
  assert.equal(row['leadId'], 'lead1')
})

test('ownership is taken from the matched message, whichever provider sent it', async () => {
  const h = await setup()
  devMode()
  for (const [provider, emailId] of [['brevo', 'in-o1'], ['resend', 'in-o2']] as const) {
    const fresh = await setup()
    devMode()
    await call(fresh, unsigned(event({ emailId, from: 'lea@example.invalid', inReplyTo: `<msg-${provider}@app.invalid>` })))
    const log = fresh.prisma.emailLog.rows.find((l) => l['id'] === `log-${provider}`)!
    assert.equal(log['ownerId'], 'owner1', 'sending user must come from the matched message')
    assert.equal(log['status'], 'REPLIED')
    // The owner and the workspace admin are each told once.
    const notes = fresh.prisma.notification.rows.filter((n) => n['type'] === 'NEW_REPLY')
    assert.deepEqual(notes.map((n) => n['userId']).sort(), ['admin1', 'owner1'])
  }
  assert.equal(h.provider.calls.length, 0, 'handling an inbound reply called an email provider')
})

test('no provider send happens while handling inbound mail', async () => {
  const h = await setup()
  devMode()
  await call(h, unsigned(event({ emailId: 'in-nosend', from: 'lea@example.invalid', inReplyTo: '<msg-brevo@app.invalid>' })))
  assert.deepEqual(h.provider.calls, [], 'an inbound reply triggered an outbound send')
})

// ── follow-up cancellation ──────────────────────────────────────────────────

test('a genuine reply cancels the lead’s pending standalone follow-ups', async () => {
  const h = await setup()
  devMode()
  // Another lead, of another member, whose follow-up must be left alone.
  await h.prisma.user.create({ data: { id: 'owner2', name: 'Other', email: 'other@example.invalid', role: 'USER', workspaceId: 'ws1' } })
  await h.prisma.lead.create({ data: { id: 'lead2', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner2', firstName: 'Other', lastName: 'Lead', email: 'other@example.invalid', normalizedEmail: 'other@example.invalid', company: 'Acme' } })

  await h.prisma.followUp.create({ data: { id: 'fu-pending', leadId: 'lead1', brandId: 'brand1', userId: 'owner1', scheduledAt: new Date(Date.now() + 86_400_000), done: false } })
  const alreadyDone = new Date(Date.now() - 86_400_000)
  await h.prisma.followUp.create({ data: { id: 'fu-done', leadId: 'lead1', brandId: 'brand1', userId: 'owner1', scheduledAt: alreadyDone, done: true, completedAt: alreadyDone } })
  await h.prisma.followUp.create({ data: { id: 'fu-other-lead', leadId: 'lead2', brandId: 'brand1', userId: 'owner2', scheduledAt: new Date(Date.now() + 86_400_000), done: false } })

  await call(h, unsigned(event({ emailId: 'in-fu', from: 'lea@example.invalid', inReplyTo: '<msg-brevo@app.invalid>' })))

  const byId = (id: string) => h.prisma.followUp.rows.find((f) => f['id'] === id)!
  assert.equal(byId('fu-pending')['done'], true, 'the replying lead’s follow-up was left pending')
  assert.ok(byId('fu-pending')['completedAt'], 'a cancelled follow-up needs a completion time')
  // History is untouched: the finished follow-up keeps the time it was finished.
  assert.equal(byId('fu-done')['completedAt']?.toString(), alreadyDone.toString())
  // Another lead's work is untouched.
  assert.equal(byId('fu-other-lead')['done'], false, 'another lead’s follow-up was cancelled')
})

test('cancellation reaches a lead that has follow-ups but no sequence', async () => {
  const h = await setup()
  devMode()
  // No batch recipients at all. The cancellation used to return early in this
  // case, so a lead with only reminders kept being chased after replying.
  await h.prisma.followUp.create({ data: { id: 'fu-solo', leadId: 'lead1', brandId: 'brand1', userId: 'owner1', scheduledAt: new Date(Date.now() + 86_400_000), done: false } })
  assert.equal(h.prisma.batchRecipient.rows.length, 0)

  await call(h, unsigned(event({ emailId: 'in-solo', from: 'lea@example.invalid', inReplyTo: '<msg-brevo@app.invalid>' })))
  assert.equal(h.prisma.followUp.rows.find((f) => f['id'] === 'fu-solo')!['done'], true)
})

test('an unmatched reply cancels nothing', async () => {
  const h = await setup()
  devMode()
  await h.prisma.followUp.create({ data: { id: 'fu-keep', leadId: 'lead1', brandId: 'brand1', userId: 'owner1', scheduledAt: new Date(Date.now() + 86_400_000), done: false } })

  const res = await call(h, unsigned(event({ emailId: 'in-unmatched', from: 'lea@example.invalid', inReplyTo: '<nothing@elsewhere.invalid>' })))
  assert.equal(res.body.unmatched, true)
  assert.equal(h.prisma.followUp.rows.find((f) => f['id'] === 'fu-keep')!['done'], false,
    'an unresolvable message must not cancel a lead’s work')
  assert.equal(h.prisma.unprocessedInboundEmail.rows.length, 1)
})

// ── marking a reply handled is a review action only ─────────────────────────

test('marking replies handled changes review state and nothing else', async () => {
  const h = await setup()
  devMode()
  await h.prisma.followUp.create({ data: { id: 'fu-after', leadId: 'lead1', brandId: 'brand1', userId: 'owner1', scheduledAt: new Date(Date.now() + 86_400_000), done: false } })
  const replies = h.load<typeof import('@/lib/server/replies')>('lib/server/replies.js')

  // A reply already exists and has already stopped automation.
  await call(h, unsigned(event({ emailId: 'in-h', from: 'lea@example.invalid', inReplyTo: '<msg-brevo@app.invalid>' })))
  const notesBefore = h.prisma.notification.rows.length
  const providerCallsBefore = h.provider.calls.length

  const result = await replies.markRepliesHandled({ leadId: 'lead1', workspaceId: 'ws1' })
  assert.equal(result.ok, true)

  const lead = h.prisma.lead.rows.find((l) => l['id'] === 'lead1')!
  assert.equal(lead['replyHandled'], true, 'the review flag must be set')
  // Everything else is exactly as the reply left it.
  assert.equal(lead['stage'], 'REPLIED', 'marking handled must not move the lead')
  assert.ok(lead['repliedAt'], 'marking handled must not clear the reply')
  assert.equal(h.prisma.leadReply.rows[0]!['handled'], true)
  assert.equal(h.provider.calls.length, providerCallsBefore, 'marking handled sent an email')
  assert.equal(h.prisma.notification.rows.length, notesBefore, 'marking handled raised a notification')
  // It neither cancels nor revives automation — the reply already did that.
  assert.equal(h.prisma.followUp.rows.find((f) => f['id'] === 'fu-after')!['done'], true,
    'automation state must be decided by the reply, not by the review click')
})

test('automation stops on the reply even if nobody ever marks it handled', async () => {
  const h = await setup()
  devMode()
  await h.prisma.followUp.create({ data: { id: 'fu-never', leadId: 'lead1', brandId: 'brand1', userId: 'owner1', scheduledAt: new Date(Date.now() + 86_400_000), done: false } })

  await call(h, unsigned(event({ emailId: 'in-never', from: 'lea@example.invalid', inReplyTo: '<msg-brevo@app.invalid>' })))

  assert.equal(h.prisma.lead.rows.find((l) => l['id'] === 'lead1')!['replyHandled'], false,
    'the reply should still be awaiting review')
  assert.equal(h.prisma.followUp.rows.find((f) => f['id'] === 'fu-never')!['done'], true,
    'automation must stop without waiting for a human')
})
