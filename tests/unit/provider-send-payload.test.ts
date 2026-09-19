/**
 * What the provider adapters actually hand to Resend and Brevo.
 *
 * The outage this pins down: `sendViaResend` passed `reply_to` to the Resend SDK,
 * whose `emails.send()` takes `replyTo` and builds the HTTP request from named
 * fields only. The snake_case key was silently dropped, so no Resend-sent email
 * ever carried a Reply-To — Resend's own record showed `reply_to: null` for
 * messages whose EmailLog had a reply token. TypeScript did not catch it because
 * the key was added through a conditional spread, which skips excess-property
 * checks. Every higher-level test stubbed the provider, so none saw the payload.
 *
 * These run the real adapters and the real Resend SDK with only `fetch`
 * replaced, and assert on two things: the exact object passed to
 * `emails.send()`, and the JSON body that would go over the wire.
 */
import test, { afterEach, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

import { getResend, sendViaResend } from '@/lib/email/providers/resend'
import { sendViaBrevo } from '@/lib/email/providers/brevo'
import { inboundReplyAddressForToken } from '@/lib/email/replyAddress'

const env = process.env as Record<string, string | undefined>
const realFetch = globalThis.fetch
const TOKEN = 'abcdefgh12345678'

type Captured = { url: string; body: Record<string, unknown> }

function stubFetch(responseBody: unknown): Captured[] {
  const captured: Captured[] = []
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    captured.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> })
    return new Response(JSON.stringify(responseBody), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return captured
}

beforeEach(() => {
  env.EMAIL_DELIVERY_ENABLED = 'true'
  env.RESEND_API_KEY = 're_test_fake_key_not_real'
  env.BREVO_API_KEY = 'brevo-test-fake-key-not-real'
  env.INBOUND_REPLY_ADDRESS = 'replies@tetramagnet.invalid'
})

const realAppUrl = env.NEXT_PUBLIC_APP_URL

afterEach(() => {
  globalThis.fetch = realFetch
  delete env.INBOUND_REPLY_ADDRESS
  // The List-Unsubscribe tests set this; put it back so test order cannot
  // decide whether a later one sees those headers.
  if (realAppUrl === undefined) delete env.NEXT_PUBLIC_APP_URL
  else env.NEXT_PUBLIC_APP_URL = realAppUrl
})

const message = () => ({
  to: 'lead@example.invalid',
  from: '"Owner" <owner@tetramagnet.invalid>',
  subject: 'Hello',
  html: '<p>Hi</p>',
  text: 'Hi',
  replyTo: inboundReplyAddressForToken(TOKEN),
  rfcMessageId: 'ours@app.invalid',
})

const UNSUB = 'b'.repeat(64)

/**
 * The List-Unsubscribe pair has to survive the same trip the Reply-To did.
 *
 * Both adapters take a single `headers` map, so the risk is not that the
 * headers are wrong but that adding them drops the Message-ID already there —
 * which would silently break reply threading. These assert on the whole map.
 */
test('both List-Unsubscribe headers reach the Resend request body, beside the Message-ID', async () => {
  env.NEXT_PUBLIC_APP_URL = 'https://app.tetramagnet.com'
  const captured = stubFetch({ id: 'resend-email-id' })
  await sendViaResend({ ...message(), unsubscribeToken: UNSUB })

  const request = captured.find((c) => c.url.includes('/emails'))!
  assert.deepEqual(request.body['headers'], {
    'Message-ID': '<ours@app.invalid>',
    'List-Unsubscribe': `<https://app.tetramagnet.com/api/unsubscribe?token=${UNSUB}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  })
  // Header-only: the body the recipient sees is untouched.
  assert.equal(request.body['html'], '<p>Hi</p>')
  assert.equal(request.body['text'], 'Hi')
})

test('both List-Unsubscribe headers reach the Brevo request body, beside the Message-Id', async () => {
  env.NEXT_PUBLIC_APP_URL = 'https://app.tetramagnet.com'
  const captured = stubFetch({ messageId: '<brevo-id@smtp-relay.invalid>' })
  await sendViaBrevo({ ...message(), unsubscribeToken: UNSUB })

  const request = captured.find((c) => c.url === 'https://api.brevo.com/v3/smtp/email')!
  assert.deepEqual(request.body['headers'], {
    'Message-Id': '<ours@app.invalid>',
    'List-Unsubscribe': `<https://app.tetramagnet.com/api/unsubscribe?token=${UNSUB}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  })
  assert.equal(request.body['htmlContent'], '<p>Hi</p>')
})

test('with no token the headers are absent and the Message-ID still goes out', async () => {
  env.NEXT_PUBLIC_APP_URL = 'https://app.tetramagnet.com'
  const resend = stubFetch({ id: 'resend-email-id' })
  await sendViaResend(message())
  assert.deepEqual(resend.find((c) => c.url.includes('/emails'))!.body['headers'],
    { 'Message-ID': '<ours@app.invalid>' })

  const brevo = stubFetch({ messageId: '<brevo-id@smtp-relay.invalid>' })
  await sendViaBrevo(message())
  assert.deepEqual(brevo.find((c) => c.url === 'https://api.brevo.com/v3/smtp/email')!.body['headers'],
    { 'Message-Id': '<ours@app.invalid>' })
})

// ── Resend ──────────────────────────────────────────────────────────────────

test('sendViaResend passes replyTo — camelCase, with the token address — to emails.send()', async () => {
  stubFetch({ id: 'resend-email-id' })
  const emails = getResend().emails
  const original = emails.send.bind(emails)
  const seen: Array<Record<string, unknown>> = []
  emails.send = (async (payload: Parameters<typeof original>[0], options?: Parameters<typeof original>[1]) => {
    seen.push(payload as unknown as Record<string, unknown>)
    return original(payload, options)
  }) as typeof emails.send

  try {
    const result = await sendViaResend(message())
    assert.equal(result.success, true)
    assert.equal(seen.length, 1)
    const payload = seen[0]!
    assert.equal(payload['replyTo'], 'replies+abcdefgh12345678@tetramagnet.invalid',
      'emails.send() must receive replyTo with the per-message token address')
    assert.ok(!('reply_to' in payload), 'reply_to is not an SDK option and is silently dropped')
  } finally {
    emails.send = original
  }
})

test('the Reply-To actually reaches the Resend API request body', async () => {
  const captured = stubFetch({ id: 'resend-email-id' })
  const result = await sendViaResend(message())

  assert.equal(result.success, true)
  const request = captured.find((c) => c.url.includes('/emails'))
  assert.ok(request, 'no request was made to the Resend emails endpoint')
  assert.equal(request!.body['reply_to'], 'replies+abcdefgh12345678@tetramagnet.invalid',
    'the wire payload must carry reply_to — this is what Resend records and puts in the header')
  assert.deepEqual(request!.body['headers'], { 'Message-ID': '<ours@app.invalid>' })
})

test('with no Reply-To configured the Resend request has none, rather than an empty one', async () => {
  delete env.INBOUND_REPLY_ADDRESS
  const captured = stubFetch({ id: 'resend-email-id' })
  await sendViaResend(message())
  assert.equal(captured[0]!.body['reply_to'], undefined)
})

// ── Brevo ───────────────────────────────────────────────────────────────────

test('the Reply-To reaches the Brevo API request body in Brevo’s shape', async () => {
  const captured = stubFetch({ messageId: '<brevo-id@smtp-relay.invalid>' })
  const result = await sendViaBrevo(message())

  assert.equal(result.success, true)
  const request = captured.find((c) => c.url === 'https://api.brevo.com/v3/smtp/email')
  assert.ok(request, 'no request was made to the Brevo send endpoint')
  assert.deepEqual(request!.body['replyTo'], { email: 'replies+abcdefgh12345678@tetramagnet.invalid' })
})
