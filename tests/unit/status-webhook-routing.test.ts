/**
 * The status webhook's provider contract, and its separation from inbound mail.
 *
 * `/api/webhooks/email` identifies the provider from an explicit `?provider=`
 * query parameter and nothing else. That is a deliberate design — the two
 * providers authenticate differently (Resend signs with Svix over the raw body,
 * Brevo presents a shared secret) and picking the wrong verifier is a security
 * decision, not a convenience. `searchParams.get` returns `null` when the
 * parameter is absent, which is exactly the `Unknown provider: null` seen in
 * production: the webhook had been registered without the parameter, so every
 * status event was refused with 400 before any signature was checked.
 *
 * These tests pin the contract so the parameter cannot quietly become optional,
 * and pin the boundary between the two routes: `email.received` belongs to
 * `/api/webhooks/inbound`, and the status route must never create a reply from
 * one.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { NextRequest } from 'next/server'

import { createHarness, type Harness } from './helpers/service-harness'

type StatusRoute = typeof import('../../app/api/webhooks/email/route')

const RESEND_SECRET_B64 = Buffer.from('status-signing-key-not-a-secret').toString('base64')
const BREVO_SECRET = 'brevo-shared-secret-not-real'

function prodMode() {
  ;(process.env as Record<string, string>).NODE_ENV = 'production'
  process.env.RESEND_WEBHOOK_SECRET = RESEND_SECRET_B64
  process.env.BREVO_WEBHOOK_SECRET = BREVO_SECRET
}

/** A Svix-signed request, as Resend sends status events. */
function resendReq(query: string, body: unknown, secretB64 = RESEND_SECRET_B64): NextRequest {
  const raw = JSON.stringify(body)
  const id = 'msg_status'
  const ts = Math.floor(Date.now() / 1000).toString()
  const sig = crypto
    .createHmac('sha256', Buffer.from(secretB64, 'base64'))
    .update(`${id}.${ts}.${raw}`)
    .digest('base64')
  return new NextRequest('http://localhost/api/webhooks/email' + query, {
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

/** Brevo presents the shared secret in a header. */
function brevoReq(query: string, body: unknown, secret = BREVO_SECRET): NextRequest {
  return new NextRequest('http://localhost/api/webhooks/email' + query, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', 'X-Brevo-Webhook-Secret': secret },
  })
}

const call = async (h: Harness, req: NextRequest) => {
  const route = h.load<StatusRoute>('app/api/webhooks/email/route.js')
  const res = await route.POST(req)
  return { status: res.status, body: await res.json().catch(() => null) }
}

function setup(): Harness {
  prodMode()
  return createHarness()
}

// ── the provider parameter is the contract ──────────────────────────────────

test('a missing provider parameter is refused with 400, before any signature check', async () => {
  const h = setup()
  // This is the production failure: the webhook was registered without
  // `?provider=resend`, so every delivery landed here.
  const res = await call(h, resendReq('', { type: 'email.bounced', data: { to: ['x@example.invalid'] } }))
  assert.equal(res.status, 400)
  assert.equal(res.body.error, 'Unknown provider')
})

test('an unrecognised provider value is refused with 400', async () => {
  const h = setup()
  for (const q of ['?provider=', '?provider=sendgrid', '?provider=RESEND ']) {
    const res = await call(h, resendReq(q, { type: 'email.bounced', data: { to: ['x@example.invalid'] } }))
    assert.equal(res.status, 400, `${q} should not be accepted`)
  }
})

// ── Resend ──────────────────────────────────────────────────────────────────

test('a correctly signed Resend event is accepted with ?provider=resend', async () => {
  const h = setup()
  const res = await call(h, resendReq('?provider=resend', {
    type: 'email.bounced',
    data: { to: ['lead@example.invalid'], bounce: { type: 'permanent' } },
  }))
  assert.equal(res.status, 200)
})

test('an unsigned or wrongly signed Resend event is rejected with 401', async () => {
  const h = setup()
  const wrong = Buffer.from('a-different-key').toString('base64')
  const bad = await call(h, resendReq('?provider=resend', { type: 'email.bounced', data: { to: ['x@example.invalid'] } }, wrong))
  assert.equal(bad.status, 401)

  const unsigned = new NextRequest('http://localhost/api/webhooks/email?provider=resend', {
    method: 'POST',
    body: JSON.stringify({ type: 'email.bounced', data: { to: ['x@example.invalid'] } }),
    headers: { 'content-type': 'application/json' },
  })
  assert.equal((await call(h, unsigned)).status, 401)
})

test('Resend status events we do not act on are acknowledged, not errored', async () => {
  const h = setup()
  // A provider that receives a non-2xx retries. Events we simply have no
  // handler for must therefore be accepted and ignored.
  for (const type of [
    'email.sent', 'email.delivery_delayed', 'email.failed', 'email.suppressed',
  ]) {
    const res = await call(h, resendReq('?provider=resend', { type, data: { to: ['x@example.invalid'] } }))
    assert.equal(res.status, 200, `${type} should be acknowledged`)
    assert.equal(res.body.skipped, true, `${type} should be skipped`)
  }
})

test('Resend delivered/clicked events are acted on, not skipped (finding #46)', async () => {
  const h = setup()
  // No email_id, so no EmailLog can match — but the event is still handled
  // as delivered/clicked rather than acknowledged as unhandled.
  const delivered = await call(h, resendReq('?provider=resend', {
    type: 'email.delivered', data: { to: ['x@example.invalid'] },
  }))
  assert.equal(delivered.status, 200)
  assert.equal(delivered.body.delivered, true)
  assert.equal(delivered.body.matched, false)
  assert.equal(delivered.body.skipped, undefined)

  const clicked = await call(h, resendReq('?provider=resend', {
    type: 'email.clicked', data: { to: ['x@example.invalid'] },
  }))
  assert.equal(clicked.status, 200)
  assert.equal(clicked.body.clicked, true)
  assert.equal(clicked.body.matched, false)
  assert.equal(clicked.body.skipped, undefined)
})

// ── Brevo ───────────────────────────────────────────────────────────────────

test('a Brevo event with the shared secret is accepted with ?provider=brevo', async () => {
  const h = setup()
  const res = await call(h, brevoReq('?provider=brevo', { event: 'hard_bounce', email: 'lead@example.invalid' }))
  assert.equal(res.status, 200)
})

test('a Brevo event with a wrong or absent secret is rejected with 401', async () => {
  const h = setup()
  assert.equal((await call(h, brevoReq('?provider=brevo', { event: 'hard_bounce', email: 'x@example.invalid' }, 'wrong'))).status, 401)

  const noSecret = new NextRequest('http://localhost/api/webhooks/email?provider=brevo', {
    method: 'POST',
    body: JSON.stringify({ event: 'hard_bounce', email: 'x@example.invalid' }),
    headers: { 'content-type': 'application/json' },
  })
  assert.equal((await call(h, noSecret)).status, 401)
})

test('Brevo events we do not act on are acknowledged, not errored', async () => {
  const h = setup()
  // 'delivered' and 'click' are acted on since finding #46, so they are not
  // in this list; they are covered by the Resend delivered/clicked test above.
  for (const event of ['request', 'unsubscribed', 'deferred']) {
    const res = await call(h, brevoReq('?provider=brevo', { event, email: 'x@example.invalid' }))
    assert.equal(res.status, 200, `${event} should be acknowledged`)
  }
})

// ── the boundary between the two routes ─────────────────────────────────────

test('an inbound reply sent to the status route is ignored, never turned into a reply', async () => {
  const h = setup()
  // If `email.received` is left subscribed on the status webhook by mistake, it
  // must be inert here: the status route has no reply handling at all, and the
  // inbound route remains the only path that can create one.
  const res = await call(h, resendReq('?provider=resend', {
    type: 'email.received',
    data: {
      email_id: 'in-1',
      from: 'lead@example.invalid',
      to: ['replies@inbound.invalid'],
      headers: { 'in-reply-to': '<msg-a@app.invalid>' },
    },
  }))
  assert.equal(res.status, 200)
  assert.equal(res.body.skipped, true, 'email.received must be skipped by the status route')
  assert.equal(h.prisma.leadReply.rows.length, 0, 'the status route created a reply')
  assert.equal(h.prisma.unprocessedInboundEmail.rows.length, 0, 'the status route retained inbound mail')
})

test('the status route never logs a recipient address', async () => {
  const h = setup()
  const seen: string[] = []
  const real = { info: console.info, warn: console.warn, error: console.error }
  for (const level of ['info', 'warn', 'error'] as const) {
    console[level] = (...args: unknown[]) => { seen.push(args.map(String).join(' ')) }
  }
  try {
    // A bounce for an address that belongs to no workspace exercises both the
    // suppression path and the "no workspace" warning.
    await call(h, resendReq('?provider=resend', {
      type: 'email.bounced',
      data: { to: ['sensitive.person@example.invalid'], bounce: { type: 'permanent' } },
    }))
    await call(h, resendReq('?provider=resend', {
      type: 'email.bounced',
      data: { to: ['soft.person@example.invalid'], bounce: { type: 'transient' } },
    }))
  } finally {
    console.info = real.info; console.warn = real.warn; console.error = real.error
  }
  const joined = seen.join('\n')
  assert.ok(!joined.includes('sensitive.person@example.invalid'), 'a recipient address reached the logs')
  assert.ok(!joined.includes('soft.person@example.invalid'), 'a recipient address reached the logs')
})
