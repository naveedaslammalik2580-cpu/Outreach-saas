/**
 * Account email must send even when outreach delivery is switched off.
 *
 * The outage this pins down: a password reset produced no email and no visible
 * error. `getResend()` in the transactional module asserted
 * `EMAIL_DELIVERY_ENABLED` — the control that exists to stop *outreach* — and
 * threw; the forgot-password route caught that (it must answer identically
 * whether or not an address exists) and the reset was lost. Anyone locked out
 * of their account stayed locked out.
 *
 * Nothing here reaches the network: `fetch` is replaced, so the real Resend SDK
 * runs against a stub.
 */
import test, { afterEach, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

import { validateEnv } from '@/lib/config/validateEnv'
import { sendPasswordResetEmail, sendVerificationEmail } from '@/lib/email/transactional'

const env = process.env as Record<string, string | undefined>
const realFetch = globalThis.fetch
const realError = console.error
const realWarn = console.warn

type Captured = { url: string; body: Record<string, unknown> }

function stubFetch(status = 200, responseBody: unknown = { id: 'resend-1' }): Captured[] {
  const captured: Captured[] = []
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    captured.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> })
    return new Response(JSON.stringify(responseBody), { status, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return captured
}

/** Collects what was logged, so a silent failure fails the test. */
function captureLogs(): string[] {
  const lines: string[] = []
  const sink = (...args: unknown[]) => { lines.push(args.map(String).join(' ')) }
  console.error = sink
  console.warn = sink
  return lines
}

beforeEach(() => {
  env.RESEND_API_KEY = 're_test_fake_key_not_real'
  env.RESEND_FROM_EMAIL = 'hello@tetramagnet.invalid'
  env.NEXT_PUBLIC_APP_URL = 'https://app.tetramagnet.invalid'
  env.TRANSACTIONAL_EMAIL_ENABLED = 'true'
})

afterEach(() => {
  globalThis.fetch = realFetch
  console.error = realError
  console.warn = realWarn
  delete env.EMAIL_DELIVERY_ENABLED
  delete env.TRANSACTIONAL_EMAIL_ENABLED
  delete env.RESEND_FROM_EMAIL
  delete env.NEXT_PUBLIC_APP_URL
})

test('a password reset sends while outreach delivery is disabled', async () => {
  env.EMAIL_DELIVERY_ENABLED = 'false'
  const calls = stubFetch()

  const sent = await sendPasswordResetEmail({
    to: 'person@example.invalid',
    resetUrl: 'https://app.tetramagnet.invalid/reset-password?token=abc',
    name: 'Person',
  })

  assert.equal(sent, true, 'the outreach kill switch must not withhold account email')
  assert.equal(calls.length, 1)
  assert.equal(calls[0]!.body['from'], 'Tetramagnet <hello@tetramagnet.invalid>')
  assert.match(String(calls[0]!.body['html']), /reset-password\?token=abc/)
})

test('verification mail sends on the same terms', async () => {
  env.EMAIL_DELIVERY_ENABLED = 'false'
  const calls = stubFetch()
  assert.equal(await sendVerificationEmail({
    to: 'person@example.invalid', verifyUrl: 'https://app.tetramagnet.invalid/verify-email?token=x', name: 'Person',
  }), true)
  assert.equal(calls.length, 1)
})

test('missing or malformed account mail settings never contact the provider', async () => {
  const calls = stubFetch()
  captureLogs()
  for (const value of [undefined, '', 'TRUE', 'true ', '1', 'flase']) {
    if (value === undefined) delete env.TRANSACTIONAL_EMAIL_ENABLED
    else env.TRANSACTIONAL_EMAIL_ENABLED = value
    assert.equal(await sendPasswordResetEmail({
      to: 'person@example.invalid', resetUrl: 'https://x.invalid/r', name: 'P',
    }), false)
  }
  assert.equal(calls.length, 0)
})

test('production rejects ambiguous account mail settings and sandbox senders', () => {
  const original = process.env
  try {
    process.env = {
      NODE_ENV: 'production', DATABASE_URL: 'postgresql://outreach_app@localhost/offline',
      JWT_ACCESS_SECRET: 'a'.repeat(32), JWT_REFRESH_SECRET: 'b'.repeat(32),
      TRACKING_SECRET: 'c'.repeat(32), TRUSTED_PROXY: 'none',
      NEXT_PUBLIC_APP_URL: 'https://app.example.invalid', INBOUND_REPLY_ADDRESS: 'reply@example.invalid',
      RESEND_API_KEY: 'fixture', RESEND_FROM_EMAIL: 'team@example.invalid', RESEND_WEBHOOK_SECRET: 'fixture',
    }
    assert.throws(validateEnv, /TRANSACTIONAL_EMAIL_ENABLED/)
    for (const value of ['', 'FALSE', 'true ']) {
      process.env.TRANSACTIONAL_EMAIL_ENABLED = value
      assert.throws(validateEnv, /TRANSACTIONAL_EMAIL_ENABLED/)
    }
    process.env.TRANSACTIONAL_EMAIL_ENABLED = 'false'
    assert.doesNotThrow(validateEnv)
    process.env.TRANSACTIONAL_EMAIL_ENABLED = 'true'
    assert.doesNotThrow(validateEnv)
    process.env.RESEND_FROM_EMAIL = 'Team <onboarding@resend.dev>'
    assert.throws(validateEnv, /sandbox address/)
  } finally {
    process.env = original
  }
})

test('account email can still be switched off deliberately', async () => {
  env.TRANSACTIONAL_EMAIL_ENABLED = 'false'
  const calls = stubFetch()
  const logs = captureLogs()

  const sent = await sendPasswordResetEmail({ to: 'person@example.invalid', resetUrl: 'https://x.invalid/r', name: 'P' })

  assert.equal(sent, false)
  assert.equal(calls.length, 0, 'nothing may reach the provider')
  assert.ok(logs.some((l) => /not configured/.test(l)), `the reason must be logged, got: ${logs.join(' | ')}`)
})

test('a missing API key reports false and says why, instead of throwing', async () => {
  delete env.RESEND_API_KEY
  const logs = captureLogs()
  stubFetch()

  const sent = await sendPasswordResetEmail({ to: 'person@example.invalid', resetUrl: 'https://x.invalid/r', name: 'P' })

  assert.equal(sent, false)
  assert.ok(logs.some((l) => /RESEND_API_KEY/.test(l)), `expected the key to be named, got: ${logs.join(' | ')}`)
})

test('a rejection by Resend is reported false and logged with the From address', async () => {
  stubFetch(422, { name: 'validation_error', message: 'The domain is not verified' })
  const logs = captureLogs()

  const sent = await sendPasswordResetEmail({ to: 'person@example.invalid', resetUrl: 'https://x.invalid/r', name: 'P' })

  assert.equal(sent, false)
  const line = logs.find((l) => /rejected by Resend/.test(l))
  assert.ok(line, `expected a rejection log, got: ${logs.join(' | ')}`)
  assert.match(line!, /hello@tetramagnet\.invalid/, 'the From address explains most rejections')
  assert.doesNotMatch(line!, /person@example\.invalid|re_test_fake_key/, 'no recipient, no key')
})

test('the Resend sandbox sender is called out, because it only reaches the account owner', async () => {
  delete env.RESEND_FROM_EMAIL
  const calls = stubFetch()
  const logs = captureLogs()

  assert.equal(await sendPasswordResetEmail({ to: 'person@example.invalid', resetUrl: 'https://x.invalid/r', name: 'P' }), true)
  assert.equal(calls[0]!.body['from'], 'Tetramagnet <onboarding@resend.dev>')
  assert.ok(logs.some((l) => /RESEND_FROM_EMAIL is not set/.test(l)), `expected a warning, got: ${logs.join(' | ')}`)
})
