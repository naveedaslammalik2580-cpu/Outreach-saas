/**
 * The Received Emails API client, with `fetch` stubbed.
 *
 * Runs the real module (not the harness fake) so the request it builds and the
 * way it reads Resend's responses are what is tested. Nothing reaches the
 * network.
 */
import test, { afterEach } from 'node:test'
import assert from 'node:assert/strict'

import { fetchReceivedEmail, receivingApiKey } from '@/lib/email/inbound/resendReceiving'

const realFetch = globalThis.fetch
const env = process.env as Record<string, string | undefined>

type Seen = { url: string; auth: string | null; method: string | undefined }

function stubFetch(status: number, body: unknown): Seen[] {
  const seen: Seen[] = []
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers)
    seen.push({ url: String(url), auth: headers.get('authorization'), method: init?.method })
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return seen
}

afterEach(() => {
  globalThis.fetch = realFetch
  delete env.RESEND_INBOUND_API_KEY
  delete env.RESEND_API_KEY
})

test('with no key configured it reports that and makes no request', async () => {
  const seen = stubFetch(200, {})
  const result = await fetchReceivedEmail('abc')
  assert.deepEqual(result, { ok: false, reason: 'not-configured' })
  assert.equal(seen.length, 0)
})

test('the dedicated receiving key is preferred over the sending key', async () => {
  env.RESEND_API_KEY = 're_send_only_fake'
  env.RESEND_INBOUND_API_KEY = 're_full_access_fake'
  assert.equal(receivingApiKey(), 're_full_access_fake')
  const seen = stubFetch(200, { headers: {}, text: null, html: null })
  await fetchReceivedEmail('abc')
  assert.equal(seen[0]!.auth, 'Bearer re_full_access_fake')
})

test('it performs a GET on the received-email endpoint', async () => {
  env.RESEND_API_KEY = 're_fake'
  const seen = stubFetch(200, { headers: {}, text: null, html: null })
  await fetchReceivedEmail('0deb0638-aaaa/../x')
  assert.equal(seen[0]!.method, 'GET')
  assert.equal(seen[0]!.url, 'https://api.resend.com/emails/receiving/0deb0638-aaaa%2F..%2Fx',
    'the id must be encoded so it cannot change the path')
})

test('headers are returned with lowercased names and verbatim values', async () => {
  env.RESEND_API_KEY = 're_fake'
  stubFetch(200, {
    headers: { 'In-Reply-To': '<ABC@app.invalid>', References: '<a@x> <b@y>' },
    text: 'hello', html: '<p>hello</p>',
  })
  const result = await fetchReceivedEmail('abc')
  assert.deepEqual(result, {
    ok: true,
    headers: { 'in-reply-to': '<ABC@app.invalid>', references: '<a@x> <b@y>' },
    text: 'hello',
    html: '<p>hello</p>',
  })
})

test('a send-only key is reported as restricted-key', async () => {
  env.RESEND_API_KEY = 're_fake'
  // The exact body Resend returned for the production key.
  stubFetch(401, { statusCode: 401, name: 'restricted_api_key', message: 'This API key is restricted to only send emails' })
  assert.deepEqual(await fetchReceivedEmail('abc'), { ok: false, reason: 'restricted-key', status: 401 })
})

test('404 and other failures are distinguished', async () => {
  env.RESEND_API_KEY = 're_fake'
  stubFetch(404, { name: 'not_found' })
  assert.deepEqual(await fetchReceivedEmail('abc'), { ok: false, reason: 'not-found', status: 404 })
  stubFetch(500, {})
  assert.deepEqual(await fetchReceivedEmail('abc'), { ok: false, reason: 'http-error', status: 500 })
})

test('a network failure is reported, not thrown', async () => {
  env.RESEND_API_KEY = 're_fake'
  globalThis.fetch = (async () => { throw new TypeError('fetch failed') }) as typeof fetch
  assert.deepEqual(await fetchReceivedEmail('abc'), { ok: false, reason: 'network-error' })
})
