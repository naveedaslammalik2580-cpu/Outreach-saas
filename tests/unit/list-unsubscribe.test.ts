/**
 * `List-Unsubscribe` and `List-Unsubscribe-Post`, RFC 2369 and RFC 8058.
 *
 * Headers only. The visible footer was removed from outbound mail on purpose,
 * so the standing guarantee tested here is that the body stays clean while the
 * mail client still gets a control it can offer — and that the one-click POST
 * the second header promises is actually answered.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'
import { listUnsubscribeHeaders } from '@/lib/email/listUnsubscribe'
import { createHarness, seedBasics, type Harness } from './helpers/service-harness'

const env = process.env as Record<string, string | undefined>
const APP_URL = 'https://app.tetramagnet.com'
function restoreAppUrl(saved: string | undefined) {
  if (saved === undefined) delete env.NEXT_PUBLIC_APP_URL
  else env.NEXT_PUBLIC_APP_URL = saved
}

const TOKEN = 'a'.repeat(64)

// ── the header pair ─────────────────────────────────────────────────────────

test('both headers are built from the token and the configured base URL', () => {
  const saved = env.NEXT_PUBLIC_APP_URL
  env.NEXT_PUBLIC_APP_URL = APP_URL
  try {
    assert.deepEqual(listUnsubscribeHeaders(TOKEN), {
      'List-Unsubscribe': `<${APP_URL}/api/unsubscribe?token=${TOKEN}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    })
    // RFC 2369 requires the angle brackets; a bare URL is ignored.
    assert.match(listUnsubscribeHeaders(TOKEN)!['List-Unsubscribe'], /^<https:\/\/.+>$/)
  } finally {
    restoreAppUrl(saved)
  }
})

test('a trailing slash on the base URL does not produce a double slash', () => {
  const saved = env.NEXT_PUBLIC_APP_URL
  env.NEXT_PUBLIC_APP_URL = `${APP_URL}///`
  try {
    assert.ok(listUnsubscribeHeaders(TOKEN)!['List-Unsubscribe'].startsWith(`<${APP_URL}/api/unsubscribe`))
  } finally {
    restoreAppUrl(saved)
  }
})

test('no token and no configured base URL both mean no headers at all', () => {
  const saved = env.NEXT_PUBLIC_APP_URL
  try {
    env.NEXT_PUBLIC_APP_URL = APP_URL
    assert.equal(listUnsubscribeHeaders(undefined), null)
    assert.equal(listUnsubscribeHeaders('   '), null)

    // Never localhost: the provider really does POST to the advertised URL, and
    // a one-click promise that cannot be kept counts against the sender.
    delete env.NEXT_PUBLIC_APP_URL
    assert.equal(listUnsubscribeHeaders(TOKEN), null)
  } finally {
    restoreAppUrl(saved)
  }
})

// ── what each provider is asked to send ─────────────────────────────────────

const send = (h: Harness, key: string) =>
  h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js').dispatchOutreach({
    brandId: 'brand1', workspaceId: 'ws1', ownerId: 'owner1', leadId: 'lead1', senderAccountId: 'snd1',
    subject: 'Hello', body: 'Message copy', source: 'MANUAL' as never, idempotencyKey: key,
  })

test('dispatch hands the stored token to the provider, and it matches the log', async () => {
  const saved = env.NEXT_PUBLIC_APP_URL
  env.NEXT_PUBLIC_APP_URL = APP_URL
  try {
    const h = createHarness()
    await seedBasics(h.prisma)
    const result = await send(h, 'lu-1')
    assert.equal(result.ok, true)

    const log = h.prisma.emailLog.rows.find((r) => r['id'] === result.emailLogId)!
    const call = h.provider.calls[0] as unknown as { unsubscribeToken?: string }
    assert.equal(call.unsubscribeToken, log['unsubscribeToken'])
    // The header the adapter will build from it resolves back to this message.
    assert.ok(listUnsubscribeHeaders(call.unsubscribeToken)!['List-Unsubscribe']
      .includes(String(log['unsubscribeToken'])))
  } finally {
    restoreAppUrl(saved)
  }
})

test('the headers stay out of the message body, both parts', async () => {
  const saved = env.NEXT_PUBLIC_APP_URL
  env.NEXT_PUBLIC_APP_URL = APP_URL
  try {
    const h = createHarness()
    await seedBasics(h.prisma)
    await send(h, 'lu-2')
    const call = h.provider.calls[0]!
    for (const part of [call.html ?? '', call.text ?? '']) {
      assert.doesNotMatch(part, /unsubscribe/i, 'no link, no footer, no leakage')
      assert.doesNotMatch(part, /List-Unsubscribe/i)
    }
  } finally {
    restoreAppUrl(saved)
  }
})

// ── the one-click endpoint the second header promises ───────────────────────

test('a one-click POST unsubscribes the lead and answers 200', async () => {
  const saved = env.NEXT_PUBLIC_APP_URL
  env.NEXT_PUBLIC_APP_URL = APP_URL
  try {
    const h = createHarness()
    await seedBasics(h.prisma)
    const result = await send(h, 'lu-3')
    const log = h.prisma.emailLog.rows.find((r) => r['id'] === result.emailLogId)!
    const token = String(log['unsubscribeToken'])

    const post = h.load<typeof import('@/app/api/unsubscribe/route')>('app/api/unsubscribe/route.js')
    const request = new NextRequest(`${APP_URL}/api/unsubscribe?token=${token}`, {
      method: 'POST',
      body: 'List-Unsubscribe=One-Click',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    })

    assert.equal((await post.POST(request)).status, 200)
    assert.equal(h.prisma.lead.rows.find((r) => r['id'] === 'lead1')!['unsubscribed'], true)

    const browser = new NextRequest(request.url, {
      method: 'POST',
      body: new URLSearchParams({ confirm: '1' }),
    })
    const resultPage = await post.POST(browser)
    assert.equal(resultPage.status, 303)
    assert.equal(resultPage.headers.get('location'), APP_URL + '/unsubscribed?success=1')

    // Idempotent: a provider that retries must not get an error.
    assert.equal((await post.POST(request)).status, 200)
  } finally {
    restoreAppUrl(saved)
  }
})

test('a missing or unknown token is refused without confirming anything', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const post = h.load<typeof import('@/app/api/unsubscribe/route')>('app/api/unsubscribe/route.js')

  const browser = await post.POST(new NextRequest(APP_URL + '/api/unsubscribe', {
    method: 'POST',
    body: new URLSearchParams({ confirm: '1' }),
  }))
  assert.equal(browser.status, 303)
  assert.equal(new URL(browser.headers.get('location')!).search, '?error=invalid')

  const none = new NextRequest(`${APP_URL}/api/unsubscribe`, { method: 'POST' })
  assert.equal((await post.POST(none)).status, 400)

  const unknown = new NextRequest(`${APP_URL}/api/unsubscribe?token=${'f'.repeat(64)}`, { method: 'POST' })
  const answer = await post.POST(unknown)
  assert.equal(answer.status, 404)
  assert.equal(await answer.text(), '', 'nothing is said about whether it ever existed')
})
