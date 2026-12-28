/**
 * Gmail mailbox connect (send-only): state, ownership, provider, routing,
 * and admin performance counting. Network is stubbed; no real Google call.
 */
import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'

import { createHarness, seedBasics, type Harness } from './helpers/service-harness'
import { encrypt, decrypt } from '@/lib/security/encryption'

const BUILD = path.resolve(__dirname, '..', '..')
const env = process.env as Record<string, string | undefined>
const realFetch = globalThis.fetch

beforeEach(() => {
  env.EMAIL_DELIVERY_ENABLED = 'true'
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
  await h.prisma.brand.create({ data: { id: 'b1', workspaceId: 'ws1', name: 'Brand', slug: 'brand' } })
  await h.prisma.brandMembership.create({ data: { workspaceId: 'ws1', userId: ownerId, brandId: 'b1' } })
  await h.prisma.senderAccount.create({
    data: { id: 's1', email: 'ann@example.invalid', name: 'Ann', ownerId, workspaceId: 'ws1', brandId: 'b1', isActive: true },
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
    sender, connectedEmail: 'ann@example.invalid', refreshToken: 'rt-123', scope: mailbox.GMAIL_SEND_SCOPE, expectedVersion: null,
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
    expectedBinding: { workspaceId: 'ws1', senderAccountId: 's1', ownerId: 'u1', brandId: 'b1' },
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
    expectedBinding: { workspaceId: 'ws1', senderAccountId: 's1', ownerId: 'u1', brandId: 'b1' },
  })
  assert.equal(out.success, false)
  assert.equal(out.ambiguous, undefined)
  assert.equal(h.prisma.mailboxConnection.rows[0]!['status'], 'EXPIRED')
})

function routingRig() {
  const h = createHarness()
  const calls: string[] = []
  const state = { gmail: { success: true, providerMessageId: 'g-1' } as Record<string, unknown> }
  stub('lib/email/providers/gmail.js', { sendViaGmail: async () => { calls.push('gmail'); return state.gmail } })
  stub('lib/email/validateEmail.js', { validateEmail: async () => ({ valid: true }) })
  delete require.cache[path.join(BUILD, 'lib/email/sendEmail.js')]
  const mod = h.load<SendEmail>('lib/email/sendEmail.js')
  return { h, calls, state, send: mod.sendEmail }
}

const message = { to: 'lead@example.invalid', from: 'Ann <ann@example.invalid>', subject: 's', html: '<p>h</p>', text: 't' }

test('only the owner may select a Gmail sender, even within the same brand', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  // The fake projects nested selects from the supplied row.
  h.prisma.senderAccount.rows[0]!['mailboxConnection'] = { ownerId: 'owner1', status: 'CONNECTED' }
  const policy = h.load<typeof import('@/lib/server/senderPolicy')>('lib/server/senderPolicy.js')
  const input = { senderAccountId: 'snd1', ownerId: 'owner1', workspaceId: 'ws1', brandId: 'brand1', timezone: 'UTC' }
  assert.equal((await policy.checkSenderEligibility(input)).ok, true)
  assert.equal((await policy.checkSenderEligibility({ ...input, actingUserId: 'admin1' })).ok, false)
  assert.equal((await policy.checkSenderEligibility({ ...input, ownerId: 'admin1' })).ok, false)
  const choices = await policy.listAssignedSenders('owner1', 'ws1', 'brand1', 'admin1')
  assert.deepEqual(choices, [])
  h.prisma.senderAccount.rows[0]!['mailboxConnection'] = null
  assert.equal((await policy.checkSenderEligibility(input)).reason, 'GMAIL_DISCONNECTED')
  assert.deepEqual(await policy.listAssignedSenders('owner1', 'ws1', 'brand1'), [])
  h.prisma.senderAccount.rows[0]!['mailboxConnection'] = { ownerId: 'owner1', status: 'REVOKED' }
  assert.equal((await policy.checkSenderEligibility(input)).reason, 'GMAIL_DISCONNECTED')
})

test('Gmail encodes only the display name for international senders', () => {
  const provider = createHarness().load<GmailProvider>('lib/email/providers/gmail.js')
  const mime = provider.buildGmailMime({ ...message, from: '"Renée" <ann@example.invalid>' })
  assert.match(mime, /^From: =\?UTF-8\?B\?UmVuw6ll\?= <ann@example\.invalid>\r\n/)
})

test('Gmail refuses other members, missing identity, and disconnected senders without fallback', async () => {
  const r = routingRig()
  await seedSender(r.h)
  const mailbox = r.h.load<Mailbox>('lib/email/mailbox/gmail.js')
  const sender = (await mailbox.loadOwnedSender('s1', 'u1', 'ws1'))!
  const connect = async () => mailbox.storeGmailConnection({
    expectedVersion: await mailbox.currentMailboxVersion(sender.id, sender.workspaceId),
    sender, connectedEmail: sender.email, refreshToken: 'rt', scope: mailbox.GMAIL_SEND_SCOPE,
  })
  await connect()
  const input = { ...message, senderAccountId: 's1', workspaceId: 'ws1', brandId: 'b1' }
  assert.equal((await r.send(input as Parameters<typeof r.send>[0])).success, false)
  assert.equal((await r.send({ ...input, mailboxOwnerId: 'admin' })).success, false)
  globalThis.fetch = async () => new Response(null, { status: 200 })
  await mailbox.disconnectGmail({
    senderAccountId: sender.id, ownerId: sender.ownerId, workspaceId: sender.workspaceId,
    expectedVersion: await mailbox.currentMailboxVersion(sender.id, sender.workspaceId),
  })
  assert.equal((await r.send({ ...input, mailboxOwnerId: 'u1' })).reason, 'GMAIL_DISCONNECTED')
  assert.deepEqual(r.calls, [])
  await connect()
  assert.equal((await r.send({ ...input, mailboxOwnerId: 'u1' })).success, true)
  assert.deepEqual(r.calls, ['gmail'])
})

test('a client configuration error leaves the Google grant intact', async () => {
  const h = createHarness()
  await seedSender(h)
  const encryptedRefreshToken = encrypt('rt')
  await h.prisma.mailboxConnection.create({ data: {
    id: 'mc1', senderAccountId: 's1', workspaceId: 'ws1', ownerId: 'u1',
    email: 'ann@example.invalid', encryptedRefreshToken,
  } })
  const provider = h.load<GmailProvider>('lib/email/providers/gmail.js')
  globalThis.fetch = async () => Response.json({ error: 'invalid_client' }, { status: 401 })
  const result = await provider.refreshGmailAccessToken('mc1', encryptedRefreshToken)
  assert.ok('error' in result)
  assert.equal(h.prisma.mailboxConnection.rows[0]!['status'], 'CONNECTED')
})

test('a stale refresh cannot expire a replacement grant or send after disconnection', async () => {
  const h = createHarness()
  await seedSender(h)
  const mailbox = h.load<Mailbox>('lib/email/mailbox/gmail.js')
  const sender = (await mailbox.loadOwnedSender('s1', 'u1', 'ws1'))!
  const connect = async (refreshToken: string) => mailbox.storeGmailConnection({
    expectedVersion: await mailbox.currentMailboxVersion(sender.id, sender.workspaceId),
    sender, connectedEmail: sender.email, refreshToken, scope: mailbox.GMAIL_SEND_SCOPE,
  })
  await connect('old')
  const provider = h.load<GmailProvider>('lib/email/providers/gmail.js')
  const input = { ...message, mailboxConnectionId: h.prisma.mailboxConnection.rows[0]!['id'] as string, expectedBinding: { workspaceId: 'ws1', senderAccountId: 's1', ownerId: 'u1', brandId: 'b1' } }
  globalThis.fetch = async () => {
    await connect('replacement')
    return Response.json({ error: 'invalid_grant' }, { status: 400 })
  }
  assert.equal((await provider.sendViaGmail(input)).success, false)
  assert.equal(h.prisma.mailboxConnection.rows[0]!['status'], 'CONNECTED')
  let calls = 0
  globalThis.fetch = async () => {
    calls++
    await h.prisma.mailboxConnection.updateMany({ where: { id: input.mailboxConnectionId },
      data: { status: 'REVOKED', encryptedRefreshToken: '' } })
    return Response.json({ access_token: 'old-access' })
  }
  assert.equal((await provider.sendViaGmail(input)).success, false)
  assert.equal(calls, 1)
})

test('connected mailbox sends via Gmail only — failure never falls back', async () => {
  const r = routingRig()
  await seedSender(r.h)
  await r.h.prisma.mailboxConnection.create({
    data: { id: 'mc1', senderAccountId: 's1', ownerId: 'u1', workspaceId: 'ws1', email: 'ann@example.invalid', encryptedRefreshToken: 'x', scopes: 'openid' },
  })
  const ok = await r.send({ ...message, senderAccountId: 's1', workspaceId: 'ws1', brandId: 'b1', mailboxOwnerId: 'u1' })
  assert.deepEqual(r.calls, ['gmail'])
  assert.equal(ok.provider, 'gmail')

  r.state.gmail = { success: false, error: 'Gmail rejected' }
  const failed = await r.send({ ...message, senderAccountId: 's1', workspaceId: 'ws1', brandId: 'b1', mailboxOwnerId: 'u1' })
  assert.equal(failed.success, false)
  assert.equal(failed.provider, 'gmail')
  assert.deepEqual(r.calls, ['gmail', 'gmail'], 'no Resend resend after Gmail failure')
})

test('a sender without a mailbox cannot send even with Resend configured', async () => {
  const r = routingRig()
  await seedSender(r.h)
  const out = await r.send({ ...message, senderAccountId: 's1', workspaceId: 'ws1', brandId: 'b1', mailboxOwnerId: 'u1' })
  assert.deepEqual(r.calls, [])
  assert.equal(out.reason, 'GMAIL_DISCONNECTED')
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
  await log('l1', 'gmail'); await log('l2', 'gmail'); await log('l3', 'resend')
  const perf = h.load<typeof import('@/lib/server/performance')>('lib/server/performance.js')
  const row = await perf.performanceForUser('ws1', { id: 'u1', name: 'Ann', email: 'ann@example.invalid', role: 'USER' })
  assert.equal(row.emailsAccepted, 3)
  assert.equal(row.gmailSent, 2)
  assert.equal(row.resendSent, 1)
  assert.equal(row.mailboxStatus, 'CONNECTED')
})
