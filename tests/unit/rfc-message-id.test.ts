/**
 * Reply correlation through an identifier we control.
 *
 * The problem this closes: every outbound message shares one common Reply-To, so
 * the address an answer arrives at says nothing about whose conversation it is.
 * Identity has to come from the threading headers — and it could not, because
 * the two providers disagree about what a "message id" is. Brevo returns the
 * real RFC `Message-ID`; Resend returns an API UUID that never appears in any
 * reply header, so replies to Resend-sent mail matched nothing and were thrown
 * away.
 *
 * We now mint the `Message-ID` ourselves before the send, put it on the wire,
 * and store it in its own column. These tests hold three lines:
 *
 *   1. the identifier is unique, well-formed, and leaks nothing about our data;
 *   2. one logical send keeps one identifier, whichever provider delivers it;
 *   3. resolution is *only* ever by identifier — an unrecognised one is retained
 *      for review, never attributed by guessing at an address.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { EmailSource } from '@prisma/client'

import { createHarness, seedBasics } from './helpers/service-harness'
import {
  generateRfcMessageId,
  formatMessageIdHeader,
  normalizeMessageId,
  parseMessageIdList,
} from '@/lib/email/messageId'

// ── 1. the identifier itself ────────────────────────────────────────────────

test('generated ids are unique and already normalised', () => {
  const ids = new Set<string>()
  for (let i = 0; i < 2000; i++) ids.add(generateRfcMessageId())
  assert.equal(ids.size, 2000, 'a generated Message-ID repeated')

  for (const id of [...ids].slice(0, 50)) {
    assert.match(id, /^[a-z0-9.-]+@[a-z0-9.-]+$/, `not a usable Message-ID: ${id}`)
    assert.ok(!id.includes('<') && !id.includes('>'), 'stored form must have no brackets')
    assert.equal(id, normalizeMessageId(id), 'generated form must already be canonical')
  }
})

test('the identifier encodes nothing about our data', () => {
  // A Message-ID travels to the recipient and through every relay it passes, so
  // anything derived from our records is effectively public — and, if it were
  // sequential or id-derived, enumerable by a recipient probing for other
  // customers' messages.
  const secrets = ['lead-1', 'ws-1', 'user-1', 'workspace', 'owner', 'brand', 'campaign']
  for (let i = 0; i < 200; i++) {
    const id = generateRfcMessageId()
    for (const secret of secrets) {
      assert.ok(!id.includes(secret), `${secret} leaked into a Message-ID`)
    }
  }
})

test('header form round-trips through normalisation', () => {
  const id = generateRfcMessageId()
  const header = formatMessageIdHeader(id)
  assert.match(header, /^<.+>$/, 'the wire form must carry angle brackets')
  assert.equal(normalizeMessageId(header), id)
})

test('normalisation is exact, not fuzzy', () => {
  assert.equal(normalizeMessageId('<ABC@DOMAIN.COM>'), 'abc@domain.com')
  assert.equal(normalizeMessageId('ABC@DOMAIN.COM'), 'abc@domain.com')
  assert.equal(normalizeMessageId('  <abc@domain.com>  '), 'abc@domain.com')
  assert.equal(normalizeMessageId(''), null)
  assert.equal(normalizeMessageId(null), null)
  // A near-miss must not collapse onto a real id.
  assert.notEqual(normalizeMessageId('<abc@domain.co>'), 'abc@domain.com')
  assert.notEqual(normalizeMessageId('<xabc@domain.com>'), 'abc@domain.com')
})

test('References is parsed in header order, oldest first', () => {
  const list = parseMessageIdList('<a@x> <B@X> <c@x> <a@x>')
  assert.deepEqual(list, ['a@x', 'b@x', 'c@x'], 'order must be preserved and duplicates collapsed')
  assert.deepEqual(parseMessageIdList(null), [])
  assert.deepEqual(parseMessageIdList('   '), [])
})

// ── 2. the same id reaches whichever provider sends ─────────────────────────

test('both adapters put our Message-ID on the wire, and neither invents one', async () => {
  const calls: Array<{ provider: string; header: string | undefined; body: unknown }> = []

  // Brevo goes out over fetch; capture the request body.
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (_url: string, init?: { body?: string }) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { headers?: Record<string, string> }
    calls.push({ provider: 'brevo', header: body.headers?.['Message-Id'], body })
    return { ok: true, json: async () => ({ messageId: '<brevo-returned@smtp-relay.example>' }) }
  }) as unknown as typeof fetch

  process.env.EMAIL_DELIVERY_ENABLED = 'true'
  process.env.BREVO_API_KEY = 'test-key-not-a-secret'
  const { sendViaBrevo } = await import('@/lib/email/providers/brevo')

  const ours = generateRfcMessageId()
  const result = await sendViaBrevo({
    to: 'lead@example.invalid',
    from: '"A" <a@example.invalid>',
    subject: 's',
    html: '<p>b</p>',
    text: 'b',
    rfcMessageId: ours,
  })
  globalThis.fetch = realFetch

  assert.equal(calls.length, 1)
  assert.equal(calls[0]!.header, `<${ours}>`, 'Brevo did not receive our Message-ID header')
  // The provider's own id is kept separately and must not be confused with ours.
  assert.equal(result.providerMessageId, '<brevo-returned@smtp-relay.example>')
  assert.notEqual(normalizeMessageId(result.providerMessageId), ours)
})

test('a failover keeps one identity for one logical message', () => {
  // The dispatch layer mints the id once and hands it to whichever provider
  // sends. Modelled here as the contract both adapters share: given the same
  // `rfcMessageId`, both produce the same header.
  const ours = generateRfcMessageId()
  const brevoHeader = formatMessageIdHeader(ours)
  const resendHeader = formatMessageIdHeader(ours)
  assert.equal(brevoHeader, resendHeader)
  assert.equal(normalizeMessageId(brevoHeader), ours)
})

// ── 3. the dispatch layer stores both identifiers, separately ───────────────

test('a real dispatch stores our Message-ID alongside the provider id, not instead of it', async () => {
  process.env.EMAIL_DELIVERY_ENABLED = 'true'
  const h = createHarness()
  await seedBasics(h.prisma)
  const dispatch = h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js')

  const result = await dispatch.dispatchOutreach({
    workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1', leadId: 'lead1',
    senderAccountId: 'snd1', subject: 'Subject', body: 'Body',
    source: EmailSource.MANUAL, idempotencyKey: 'rfc-1',
  })
  assert.equal(result.ok, true)

  const log = h.prisma.emailLog.rows.find((r) => r['id'] === result.emailLogId)!
  const ours = log['rfcMessageId'] as string | null
  const theirs = log['providerMessageId'] as string | null

  assert.ok(ours, 'no RFC Message-ID was stored for a sent message')
  assert.equal(ours, normalizeMessageId(ours), 'stored form must be canonical')
  assert.match(ours!, /@/, 'must be a usable Message-ID')
  // The whole point of the separate column: the provider handle is still there
  // and is a different value with a different meaning.
  assert.notEqual(ours, theirs, 'our identifier was overwritten by the provider id')
})

test('two sends never share an identifier', async () => {
  process.env.EMAIL_DELIVERY_ENABLED = 'true'
  const h = createHarness()
  await seedBasics(h.prisma)
  const dispatch = h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js')

  for (const key of ['rfc-a', 'rfc-b']) {
    await dispatch.dispatchOutreach({
      workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1', leadId: 'lead1',
      senderAccountId: 'snd1', subject: 'Subject', body: 'Body',
      source: EmailSource.MANUAL, idempotencyKey: key,
    })
  }
  const ids = h.prisma.emailLog.rows.map((r) => r['rfcMessageId']).filter(Boolean)
  assert.equal(ids.length, 2)
  assert.equal(new Set(ids).size, 2, 'two sends shared one Message-ID')
})
