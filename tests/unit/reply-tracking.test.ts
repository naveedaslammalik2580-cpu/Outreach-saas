import test, { afterEach, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createHarness } from './helpers/service-harness'

const original = process.env
const originalFetch = globalThis.fetch
const calls: RequestInit[] = []

beforeEach(() => {
  process.env = {
    ...original, INBOUND_REPLY_ADDRESS: 'replies@inbound.example.invalid',
    RESEND_INBOUND_WEBHOOK_SECRET: 'fixture', RESEND_API_KEY: 'fixture',
    RESEND_FROM_EMAIL: 'account@example.invalid', TRANSACTIONAL_EMAIL_ENABLED: 'true',
    REPLY_FORWARDING_ENABLED: 'true', REPLY_FORWARDING_CONNECTION_IDS: 'c1',
  }
  calls.length = 0
  globalThis.fetch = async (_url, options) => {
    calls.push(options ?? {})
    return new Response('{}')
  }
})

afterEach(() => {
  process.env = original
  globalThis.fetch = originalFetch
})

const input = { emailLogId: 'log', emailId: 'inbound-id', fromEmail: 'lead@example.invalid', bodyText: 'Hello' }

function fixture() {
  const h = createHarness()
  const tracking = h.load<typeof import('@/lib/server/replyTracking')>('lib/server/replyTracking.js')
  const { forwardReplyCopy } = h.load<typeof import('@/lib/server/replyCopy')>('lib/server/replyCopy.js')
  const scope = { workspaceId: 'w1', ownerId: 'u1', brandId: 'b1' }
  const origin = {
    ...scope, id: 'log', provider: 'gmail', outcome: 'ACCEPTED', senderAccountId: 'sender',
    from: 'Owner <owner@example.invalid>', lead: { ...scope }, replyToken: 'abcdefghijklmnop',
  }
  const mailbox = {
    ...scope, id: 'c1', senderAccountId: 'sender', provider: 'GMAIL', status: 'CONNECTED',
    email: 'owner@example.invalid', senderAccount: { ...scope, isActive: true },
  }
  h.prisma.emailLog.rows.push(origin)
  h.prisma.mailboxConnection.rows.push(mailbox)
  return { tracking, forwardReplyCopy, mailbox, origin, h }
}

test('reply status checks address shape and requires signing and reading settings', () => {
  const { tracking } = fixture()
  assert.equal(tracking.trackingConfiguration().configured, true)
  process.env.INBOUND_REPLY_ADDRESS = 'already+tagged@example.invalid'
  assert.equal(tracking.trackingConfiguration().configured, false)
  process.env.RESEND_INBOUND_WEBHOOK_SECRET = ''
  process.env.RESEND_INBOUND_API_KEY = ''
  process.env.RESEND_API_KEY = ''
  assert.equal(tracking.trackingConfiguration().signed, false)
  assert.equal(tracking.trackingConfiguration().readable, false)
})

test('issues are attributed only to the workspace and owner behind a unique token', async () => {
  const { tracking } = fixture()
  const recipient = 'replies+abcdefghijklmnop@inbound.example.invalid'
  assert.equal(await tracking.scopedIssue('processing', [recipient]), 'inbound:w1:u1:processing')
  assert.equal(await tracking.scopedIssue('processing', [recipient, recipient.replace('abcd','zzzz')]), 'processing')
  assert.equal(await tracking.scopedIssue('processing', ['lead@example.invalid']), 'processing')
})

test('copy to the original Gmail uses a stable idempotency key and plain text', async () => {
  const { forwardReplyCopy } = fixture()
  assert.equal(await forwardReplyCopy(input), 'accepted')
  assert.equal(calls.length, 1)
  const body = JSON.parse(String(calls[0]?.body))
  assert.deepEqual(body.to, ['owner@example.invalid'])
  assert.equal(body.html, undefined)
  assert.match(body.text, /Hello/)
  assert.equal(new Headers(calls[0]?.headers).get('Idempotency-Key'), 'reply-copy-inbound-id')
})

test('copy refuses missing consent, changed ownership, disconnected and foreign mailboxes', async () => {
  const { forwardReplyCopy, mailbox, origin } = fixture()
  for (const value of ['', 'false', 'TRUE']) {
    process.env.REPLY_FORWARDING_ENABLED = value
    assert.equal(await forwardReplyCopy(input), 'skipped')
  }
  process.env.REPLY_FORWARDING_ENABLED = 'true'
  for (const change of [{ id: 'other' }, { email: 'other@example.invalid' }, { status: 'REVOKED' },
    { workspaceId: 'other' }, { ownerId: 'other' }, { senderAccountId: 'other' }]) {
    const saved = { ...mailbox }
    Object.assign(mailbox, change)
    assert.equal(await forwardReplyCopy(input), 'skipped')
    Object.assign(mailbox, saved)
  }
  origin.lead.ownerId = 'other'
  assert.equal(await forwardReplyCopy(input), 'skipped')
  assert.equal(calls.length, 0)
})

test('copy transport errors are isolated from reply processing', async () => {
  const { forwardReplyCopy } = fixture()
  globalThis.fetch = async () => { throw new Error('offline') }
  assert.equal(await forwardReplyCopy(input), 'failed')
})
