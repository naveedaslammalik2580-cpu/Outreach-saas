import test, { afterEach, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

import { buildGmailMime } from '@/lib/email/providers/gmail'
import { inboundReplyAddressForToken } from '@/lib/email/replyAddress'

const env = process.env as Record<string, string | undefined>
const TOKEN = 'abcdefgh12345678'

beforeEach(() => {
  env.INBOUND_REPLY_ADDRESS = 'replies@tetramagnet.invalid'
})

const realAppUrl = env.NEXT_PUBLIC_APP_URL

afterEach(() => {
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

test('Gmail preserves reply routing, threading and one-click unsubscribe together', () => {
  env.NEXT_PUBLIC_APP_URL = 'https://app.tetramagnet.com'
  const mime = buildGmailMime({ ...message(), unsubscribeToken: UNSUB })
  assert.ok(mime.includes('Reply-To: ' + message().replyTo))
  assert.match(mime, /Message-ID: <ours@app.invalid>/i)
  assert.ok(mime.includes('List-Unsubscribe: <https://app.tetramagnet.com/'))
  assert.ok(mime.includes(UNSUB))
  assert.ok(mime.includes('List-Unsubscribe-Post: List-Unsubscribe=One-Click'))
  assert.doesNotMatch(buildGmailMime(message()), /List-Unsubscribe/)
})
