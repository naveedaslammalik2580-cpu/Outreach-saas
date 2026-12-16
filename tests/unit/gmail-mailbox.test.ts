/**
 * Gmail mailbox connect (send-only): state, ownership, provider, routing,
 * and admin performance counting. Network is stubbed; no real Google call.
 */
import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'

import { createHarness, type Harness } from './helpers/service-harness'
import { encrypt, decrypt } from '@/lib/security/encryption'

const BUILD = path.resolve(__dirname, '..', '..')
const env = process.env as Record<string, string | undefined>
const realFetch = globalThis.fetch

beforeEach(() => {
  env.EMAIL_DELIVERY_ENABLED = 'true'
  env.BREVO_API_KEY = 'test-brevo'
  env.RESEND_API_KEY = 'test-resend'
  env.GOOGLE_CLIENT_ID = 'test-client'
  env.GOOGLE_CLIENT_SECRET = 'test-secret'
  env.ENCRYPTION_KEY = 'a'.repeat(64)
  env.JWT_ACCESS_SECRET = 'test-state-secret'
  env.NEXT_PUBLIC_APP_URL = 'https://app.example.invalid'
  globalThis.fetch = realFetch
})

function stub(rel: string, exports: object) {
  const file = path.join(BUILD, rel)
  require.cache[file] = { id: file, filename: file, loaded: true, exports } as NodeJS.Module
}

type Mailbox = typeof import('@/lib/email/mailbox/gmail')
type GmailProvider = typeof import('@/lib/email/providers/gmail')
type SendEmail = typeof import('@/lib/email/sendEmail')

async function seedSender(h: Harness, ownerId = 'u1') {
  await h.prisma.workspace.create({ data: { id: 'ws1', name: 'W' } })
  await h.prisma.user.create({ data: { id: 'u1', name: 'Ann', email: 'ann@example.invalid', role: 'USER', workspaceId: 'ws1' } })
  await h.prisma.user.create({ data: { id: 'admin', name: 'Admin', email: 'admin@example.invalid', role: 'ADMIN', workspaceId: 'ws1' } })
  await h.prisma.senderAccount.create({
    data: { id: 's1', email: 'ann@example.invalid', name: 'Ann', ownerId, workspaceId: 'ws1', brandId: 'b1' },
  })
}

test('encryption roundtrip protects the stored refresh token', () => {
  const sealed = encrypt('refresh-token-value')
  assert.notEqual(sealed, 'refresh-token-value')
  assert.equal(decrypt(sealed), 'refresh-token-value')
})

test('oauth state is signed, bound to user+sender, and tamper-evident', () => {
  const h = createHarness()
  const mailbox = h.load<Mailbox>('lib/email/mailbox/gmail.js')
  const flow = mailbox.createOAuthFlow('u1', 's1')
  const state = mailbox.verifyOAuthState(flow.state)
  assert.equal(state?.senderAccountId, 's1')
  assert.equal(state?.userId, 'u1')
  assert.equal(mailbox.verifyOAuthState(flow.state.replace(/.$/, 'x')), null)
  assert.equal(mailbox.verifyOAuthState('nonsense'), null)
  assert.equal(mailbox.verifyOAuthState(null), null)
  const url = mailbox.gmailAuthUrl(mailbox.gmailConfig()!, flow.state, flow.codeChallenge)
  assert.match(url, /gmail\.send/)
  assert.doesNotMatch(url, /gmail\.readonly|gmail\.modify/)
  assert.match(url, /access_type=offline/)
  assert.match(url, /code_challenge_method=S256/)
  assert.ok(url.includes(`code_challenge=${flow.codeChallenge}`))
})

test('oauth cookie nonce binds the flow to the starting browser, with PKCE', async () => {
  const h = createHarness()
  const mailbox = h.load<Mailbox>('lib/email/mailbox/gmail.js')
  const flow = mailbox.createOAuthFlow('u1', 's1')
  const state = mailbox.verifyOAuthState(flow.state)!

  // The nonce/verifier themselves never ride in the state or the auth URL.
  const [nonce, verifier] = flow.cookieValue.split('.')
  assert.ok(!flow.state.includes(nonce!))
  assert.ok(!flow.state.includes(verifier!))
  const url = mailbox.gmailAuthUrl(mailbox.gmailConfig()!, flow.state, flow.codeChallenge)
  assert.ok(!url.includes(verifier!))

  // Correct cookie yields the verifier; missing/foreign/tampered is refused.
  assert.equal(mailbox.verifyOAuthCookie(state, flow.cookieValue)?.codeVerifier, verifier)
  assert.equal(mailbox.verifyOAuthCookie(state, null), null)
  assert.equal(mailbox.verifyOAuthCookie(state, undefined), null)
  assert.equal(mailbox.verifyOAuthCookie(state, ''), null)
  const foreign = mailbox.createOAuthFlow('u1', 's1')
  assert.equal(mailbox.verifyOAuthCookie(state, foreign.cookieValue), null)
  assert.equal(mailbox.verifyOAuthCookie(state, `tampered.${verifier}`), null)

  // The token exchange presents the verifier (PKCE), not just the code.
  let sentBody = ''
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    sentBody = String(init?.body)
    return new Response(
      JSON.stringify({ access_token: 'at', refresh_token: 'rt', scope: 'openid' }),
      { status: 200 },
    )
  }) as typeof fetch
  await mailbox.exchangeCodeForTokens(mailbox.gmailConfig()!, 'code-1', verifier!)
  assert.match(sentBody, new RegExp(`code_verifier=${verifier}`))
})

test('connected email must match the sender address', () => {
  const h = createHarness()
  const mailbox = h.load<Mailbox>('lib/email/mailbox/gmail.js')
  assert.equal(mailbox.emailMatchesSender('Ann@Example.invalid', 'ann@example.invalid'), true)
  assert.equal(mailbox.emailMatchesSender('other@example.invalid', 'ann@example.invalid'), false)
})

test('only the sender owner may connect or disconnect — not even an admin', async () => {
  const h = createHarness()
  await seedSender(h)
  const mailbox = h.load<Mailbox>('lib/email/mailbox/gmail.js')
  assert.ok(await mailbox.loadOwnedSender('s1', 'u1', 'ws1'))
  assert.equal(await mailbox.loadOwnedSender('s1', 'admin', 'ws1'), null)
  assert.equal(await mailbox.loadOwnedSender('s1', 'u1', 'other-ws'), null)
})

test('stored connection keeps the token encrypted and status view hides it', async () => {
  const h = createHarness()
  await seedSender(h)
  const mailbox = h.load<Mailbox>('lib/email/mailbox/gmail.js')
  const sender = (await mailbox.loadOwnedSender('s1', 'u1', 'ws1'))!
  await mailbox.storeGmailConnection({
    sender, connectedEmail: 'ann@example.invalid', refreshToken: 'rt-123', scope: 'openid email',
  })
  const row = h.prisma.mailboxConnection.rows[0]!
  assert.notEqual(row['encryptedRefreshToken'], 'rt-123')
  assert.equal(decrypt(row['encryptedRefreshToken'] as string), 'rt-123')
  const view = mailbox.mailboxStatusView(row as never)!
  assert.deepEqual(Object.keys(view).sort(), ['email', 'provider', 'status'])
})

test('gmail MIME carries from/to/subject/reply-to/message-id/list-unsubscribe', () => {
  const h = createHarness()
  const provider = h.load<GmailProvider>('lib/email/providers/gmail.js')
  const mime = provider.buildGmailMime({
    to: 'lead@example.invalid', from: 'Ann <ann@example.invalid>', subject: 'Hello',
    html: '<p>Hi</p>', text: 'Hi', replyTo: 'replies+tok@example.invalid',
    rfcMessageId: 'abc@app.example.invalid', unsubscribeToken: 'tok123',
  })
  assert.match(mime, /From: Ann <ann@example\.invalid>/)
  assert.match(mime, /To: lead@example\.invalid/)
  assert.match(mime, /Subject: Hello/)
  assert.match(mime, /Reply-To: replies\+tok@example\.invalid/)
  assert.match(mime, /Message-ID: <abc@app\.example\.invalid>/)
  assert.match(mime, /List-Unsubscribe: <https:\/\/app\.example\.invalid\/api\/unsubscribe\?token=tok123>/)
  assert.match(mime, /multipart\/alternative/)
})

test('gmail provider refreshes the token and posts base64url raw', async () => {
  const h = createHarness()
  await seedSender(h)
  await h.prisma.mailboxConnection.create({
    data: {
      id: 'mc1', senderAccountId: 's1', ownerId: 'u1', workspaceId: 'ws1',
      email: 'ann@example.invalid', encryptedRefreshToken: encrypt('rt-1'), scopes: 'openid',
    },
  })
  const calls: string[] = []
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push(String(url))
    if (String(url).includes('oauth2.googleapis.com')) {
      return new Response(JSON.stringify({ access_token: 'at-1' }), { status: 200 })
    }
    const body = JSON.parse(String(init?.body)) as { raw: string }
    assert.match(Buffer.from(body.raw, 'base64url').toString('utf8'), /Subject: Hi/)
    return new Response(JSON.stringify({ id: 'gmail-msg-1' }), { status: 200 })
  }) as typeof fetch
  const provider = h.load<GmailProvider>('lib/email/providers/gmail.js')
  const out = await provider.sendViaGmail({
    to: 'lead@example.invalid', from: 'Ann <ann@example.invalid>', subject: 'Hi',
    html: '<p>x</p>', text: 'x', mailboxConnectionId: 'mc1',
  })
  assert.equal(out.success, true)
  assert.equal(out.providerMessageId, 'gmail-msg-1')
  assert.equal(calls.length, 2)
})

test('invalid_grant marks the connection EXPIRED with a definite failure', async () => {
  const h = createHarness()
  await seedSender(h)
  await h.prisma.mailboxConnection.create({
    data: {
      id: 'mc1', senderAccountId: 's1', ownerId: 'u1', workspaceId: 'ws1',
      email: 'ann@example.invalid', encryptedRefreshToken: encrypt('rt-1'), scopes: 'openid',
    },
  })
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'Token expired' }), { status: 400 })) as typeof fetch
  const provider = h.load<GmailProvider>('lib/email/providers/gmail.js')
  const out = await provider.sendViaGmail({
    to: 'lead@example.invalid', from: 'Ann <ann@example.invalid>', subject: 'Hi',
    html: '<p>x</p>', text: 'x', mailboxConnectionId: 'mc1',
  })
  assert.equal(out.success, false)
  assert.equal(out.ambiguous, undefined)
  assert.equal(h.prisma.mailboxConnection.rows[0]!['status'], 'EXPIRED')
})

function routingRig() {
  const h = createHarness()
  const calls: string[] = []
  const state = { gmail: { success: true, providerMessageId: 'g-1' } as Record<string, unknown> }
  stub('lib/email/providers/brevo.js', { sendViaBrevo: async () => { calls.push('brevo'); return { success: true } } })
  stub('lib/email/providers/resend.js', { sendViaResend: async () => { calls.push('resend'); return { success: true } } })
  stub('lib/email/providers/gmail.js', { sendViaGmail: async () => { calls.push('gmail'); return state.gmail } })
  stub('lib/email/validateEmail.js', { validateEmail: async () => ({ valid: true }) })
  delete require.cache[path.join(BUILD, 'lib/email/sendEmail.js')]
  const mod = h.load<SendEmail>('lib/email/sendEmail.js')
  return { h, calls, state, send: mod.sendEmail }
}

const message = { to: 'lead@example.invalid', from: 'Ann <ann@example.invalid>', subject: 's', html: '<p>h</p>', text: 't' }

test('connected mailbox sends via Gmail only — failure never falls back', async () => {
  const r = routingRig()
  await seedSender(r.h)
  await r.h.prisma.mailboxConnection.create({
    data: { id: 'mc1', senderAccountId: 's1', ownerId: 'u1', workspaceId: 'ws1', email: 'ann@example.invalid', encryptedRefreshToken: 'x', scopes: 'openid' },
  })
  const ok = await r.send({ ...message, senderAccountId: 's1', workspaceId: 'ws1' })
  assert.deepEqual(r.calls, ['gmail'])
  assert.equal(ok.provider, 'gmail')

  r.state.gmail = { success: false, error: 'Gmail rejected' }
  const failed = await r.send({ ...message, senderAccountId: 's1', workspaceId: 'ws1' })
  assert.equal(failed.success, false)
  assert.equal(failed.provider, 'gmail')
  assert.deepEqual(r.calls, ['gmail', 'gmail'], 'no Brevo/Resend resend after Gmail failure')
})

test('no connected mailbox keeps the Brevo to Resend path unchanged', async () => {
  const r = routingRig()
  await seedSender(r.h)
  const out = await r.send({ ...message, senderAccountId: 's1', workspaceId: 'ws1' })
  assert.deepEqual(r.calls, ['brevo'])
  assert.equal(out.provider, 'brevo')
})

test('admin performance counts Gmail sends per user with mailbox status', async () => {
  const h = createHarness()
  await seedSender(h)
  await h.prisma.mailboxConnection.create({
    data: { id: 'mc1', senderAccountId: 's1', ownerId: 'u1', workspaceId: 'ws1', email: 'ann@example.invalid', encryptedRefreshToken: 'x', scopes: 'openid' },
  })
  const log = (id: string, provider: string) => h.prisma.emailLog.create({
    data: {
      id, workspaceId: 'ws1', brandId: 'b1', leadId: 'lead1', sentById: 'u1', ownerId: 'u1',
      to: 'x@example.invalid', subject: 's', body: 'b', status: 'SENT', outcome: 'ACCEPTED',
      source: 'MANUAL', provider, campaignId: null, batchId: null, createdAt: new Date(),
    },
  })
  await log('l1', 'gmail'); await log('l2', 'gmail'); await log('l3', 'brevo')
  const perf = h.load<typeof import('@/lib/server/performance')>('lib/server/performance.js')
  const row = await perf.performanceForUser('ws1', { id: 'u1', name: 'Ann', email: 'ann@example.invalid', role: 'USER' })
  assert.equal(row.emailsAccepted, 3)
  assert.equal(row.gmailSent, 2)
  assert.equal(row.brevoSent, 1)
  assert.equal(row.mailboxStatus, 'CONNECTED')
})
