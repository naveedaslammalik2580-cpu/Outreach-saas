/**
 * A sender account's display name is optional.
 *
 * With one, mail goes out as `"Amir Nazir" <amir@…>`; without one, as the bare
 * address. What must never reach a provider is the half-formed `"" <amir@…>`,
 * or — as Brevo's adapter used to produce for an unparseable From — a `name`
 * field holding the whole header.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { createHarness, seedBasics, type Harness } from './helpers/service-harness'
import { formatFromHeader, parseFromHeader } from '@/lib/email/fromAddress'
import { senderLabel } from '@/lib/names/senderName'
import { createSenderAccountSchema, updateSenderAccountSchema } from '@/lib/api/validation'
import { sendViaBrevo } from '@/lib/email/providers/brevo'

const env = process.env as Record<string, string | undefined>

// ── the header ──────────────────────────────────────────────────────────────

test('a display name is quoted; without one the address stands alone', () => {
  assert.equal(formatFromHeader('Amir Nazir', 'amir@tetramagnet.com'), '"Amir Nazir" <amir@tetramagnet.com>')
  for (const empty of ['', '   ', null, undefined]) {
    assert.equal(formatFromHeader(empty, 'amir@tetramagnet.com'), 'amir@tetramagnet.com')
  }
})

test('quotes and backslashes cannot break out of the display name', () => {
  assert.equal(formatFromHeader('Amir "The Closer" \\ Nazir', 'amir@x.com'), '"Amir The Closer  Nazir" <amir@x.com>')
})

test('a header parses back into its two halves, with no name when it has none', () => {
  assert.deepEqual(parseFromHeader('"Amir Nazir" <amir@x.com>'), { name: 'Amir Nazir', email: 'amir@x.com' })
  assert.deepEqual(parseFromHeader('Amir Nazir <amir@x.com>'), { name: 'Amir Nazir', email: 'amir@x.com' })
  assert.deepEqual(parseFromHeader('amir@x.com'), { name: null, email: 'amir@x.com' })
  assert.deepEqual(parseFromHeader('"" <amir@x.com>'), { name: null, email: 'amir@x.com' })
})

// ── validation ──────────────────────────────────────────────────────────────

test('a sender account can be created without a display name', () => {
  const base = { brandId: 'brand1', email: 'amir@tetramagnet.com' }
  assert.equal(createSenderAccountSchema.safeParse(base).success, true, 'name may be omitted entirely')
  assert.equal(createSenderAccountSchema.parse(base).name, '')
  assert.equal(createSenderAccountSchema.parse({ ...base, name: '   ' }).name, '')
  assert.equal(createSenderAccountSchema.parse({ ...base, name: 'Amir Nazir' }).name, 'Amir Nazir')
})

test('an edit can clear a display name, and leaves it alone when untouched', () => {
  assert.equal(updateSenderAccountSchema.parse({ name: '' }).name, '', 'blank clears it')
  assert.equal(updateSenderAccountSchema.parse({ dailyLimit: 10 }).name, undefined,
    'an edit that does not mention the name must not wipe it')
})

test('a sender with no display name is labelled by its address alone', () => {
  assert.equal(senderLabel({ name: 'Amir', email: 'amir@x.com' }), 'Amir (amir@x.com)')
  assert.equal(senderLabel({ name: '', email: 'amir@x.com' }), 'amir@x.com')
  assert.equal(senderLabel({ name: null, email: 'amir@x.com' }), 'amir@x.com')
})

// ── sending ─────────────────────────────────────────────────────────────────

const send = (h: Harness, key: string) =>
  h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js').dispatchOutreach({
    brandId: 'brand1', workspaceId: 'ws1', ownerId: 'owner1', leadId: 'lead1', senderAccountId: 'snd1',
    subject: 'Hello {{senderName}}', body: 'From {{senderName}}', source: 'MANUAL' as never, idempotencyKey: key,
  })

test('a named sender sends as "Name" <address>', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)

  await send(h, 'k1')
  assert.equal(h.provider.calls[0]!.from, '"Owner Sender" <owner-sender@example.com>')
})

test('a sender with no display name sends from the address alone', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const sender = h.prisma.senderAccount.rows.find((r) => r['id'] === 'snd1')!
  sender['name'] = ''

  await send(h, 'k1')
  const call = h.provider.calls[0]!
  assert.equal(call.from, 'owner-sender@example.com')
  assert.doesNotMatch(call.from, /<|>|""/, 'no empty quoted name')
  assert.equal(call.subject, 'Hello owner-sender@example.com', '{{senderName}} falls back to the address')
})

// ── the Brevo adapter ───────────────────────────────────────────────────────

/** Runs the real adapter with only `fetch` replaced, and returns the JSON sent. */
async function brevoPayload(from: string): Promise<Record<string, unknown>> {
  const realFetch = globalThis.fetch
  let body: Record<string, unknown> = {}
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    return new Response(JSON.stringify({ messageId: '<brevo-1@smtp>' }), { status: 201, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  env.EMAIL_DELIVERY_ENABLED = 'true'
  env.BREVO_API_KEY = 'brevo-test-fake-key-not-real'
  try {
    const result = await sendViaBrevo({ to: 'lead@example.invalid', from, subject: 'Hi', html: '<p>Hi</p>', text: 'Hi' })
    assert.equal(result.success, true)
    return body
  } finally {
    globalThis.fetch = realFetch
  }
}

test('Brevo is given a name only when there is one', async () => {
  assert.deepEqual((await brevoPayload('"Amir Nazir" <amir@x.com>')).sender, { name: 'Amir Nazir', email: 'amir@x.com' })

  const bare = (await brevoPayload('amir@x.com')).sender as Record<string, unknown>
  assert.deepEqual(bare, { email: 'amir@x.com' }, 'no name field at all — not the whole header, not an empty string')
  assert.equal('name' in bare, false)
})
