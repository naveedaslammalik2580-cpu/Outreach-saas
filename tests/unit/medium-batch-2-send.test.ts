/**
 * Medium batch 2 (send path): findings 17, 18, 23, 26, 27.
 *
 * 17 Gmail disconnect revokes the Google grant, honestly reported.
 * 18 Callback validates granted scope, verified email, sender match.
 * 23 Enforced limits: sender dailyLimit shared across users, warmup ramp,
 *    campaign dailyLimit — min of applicable, atomically reserved.
 * 26 Provider timeouts + ambiguity classification (5xx / malformed success
 *    = uncertain, definite 4xx may fail over).
 * 27 Failed/uncertain EmailLog rows keep the unsubscribe token.
 *
 * Network is stubbed throughout; no real Google/provider call.
 */
import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { NextRequest } from 'next/server'

import { createHarness, seedBasics, type Harness } from './helpers/service-harness'
import { encrypt } from '@/lib/security/encryption'
import {
  PROVIDER_TIMEOUT_MS,
  isAmbiguousProviderError,
  isAmbiguousProviderStatus,
  providerTimeoutSignal,
} from '@/lib/email/providerAmbiguity'
import { effectiveSenderDailyLimit, warmupDailyCap } from '@/lib/workflow/constants'
import { sendViaBrevo } from '@/lib/email/providers/brevo'
import { sendViaResend } from '@/lib/email/providers/resend'

const BUILD = path.resolve(__dirname, '..', '..')
const env = process.env as Record<string, string | undefined>
const realFetch = globalThis.fetch

beforeEach(() => {
  env.EMAIL_DELIVERY_ENABLED = 'true'
  env.BREVO_API_KEY = 'test-brevo-key'
  env.RESEND_API_KEY = 'test-resend-key'
  env.GOOGLE_CLIENT_ID = 'test-client'
  env.GOOGLE_CLIENT_SECRET = 'test-secret'
  env.ENCRYPTION_KEY = 'a'.repeat(64)
  env.JWT_ACCESS_SECRET = 'test-only-access-secret-not-a-real-key'
  env.NEXT_PUBLIC_APP_URL = 'https://app.example.invalid'
  globalThis.fetch = realFetch
})

type Mailbox = typeof import('@/lib/email/mailbox/gmail')
type GmailProvider = typeof import('@/lib/email/providers/gmail')
type Dispatch = typeof import('@/lib/server/dispatch')

const message = {
  to: 'lead@example.invalid',
  from: 'Ann <ann@example.invalid>',
  subject: 'Hi',
  html: '<p>x</p>',
  text: 'x',
}

async function seedMailbox(h: Harness, encryptedRefreshToken = encrypt('rt-1')) {
  await seedBasics(h.prisma)
  await h.prisma.mailboxConnection.create({
    data: {
      id: 'mc1', senderAccountId: 'snd1', ownerId: 'owner1', workspaceId: 'ws1',
      email: 'owner-sender@example.com', encryptedRefreshToken, scopes: 'openid email',
    },
  })
}

// ── #17 disconnect revokes the Google grant ─────────────────────────────────

test('#17 disconnect revokes at Google before deleting the local row', async () => {
  const h = createHarness()
  await seedMailbox(h)
  const calls: Array<{ url: string; body: string }> = []
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), body: String(init?.body) })
    // The row must still exist while revocation is in flight.
    assert.equal(h.prisma.mailboxConnection.rows.length, 1)
    return new Response(null, { status: 200 })
  }) as typeof fetch

  const mailbox = h.load<Mailbox>('lib/email/mailbox/gmail.js')
  const result = await mailbox.disconnectGmail('snd1')
  assert.deepEqual(result, { disconnected: true, googleGrantRevoked: true })
  assert.equal(calls.length, 1)
  assert.equal(calls[0]!.url, 'https://oauth2.googleapis.com/revoke')
  assert.match(calls[0]!.body, /token=rt-1/)
  assert.equal(h.prisma.mailboxConnection.rows.length, 0)
})

test('#17 revoke failure still deletes locally but is reported, not hidden', async () => {
  const h = createHarness()
  await seedMailbox(h)
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: 'server_error' }), { status: 500 })) as typeof fetch

  const mailbox = h.load<Mailbox>('lib/email/mailbox/gmail.js')
  const result = await mailbox.disconnectGmail('snd1')
  assert.equal(result.disconnected, true)
  assert.equal(result.googleGrantRevoked, false)
  assert.match(result.revokeError ?? '', /500/)
  assert.equal(h.prisma.mailboxConnection.rows.length, 0, 'local row deleted either way')
})

test('#17 network failure and undecryptable token are reported as not revoked', async () => {
  const h = createHarness()
  await seedMailbox(h)
  globalThis.fetch = (async () => { throw new Error('fetch failed') }) as typeof fetch
  const mailbox = h.load<Mailbox>('lib/email/mailbox/gmail.js')
  const net = await mailbox.disconnectGmail('snd1')
  assert.equal(net.googleGrantRevoked, false)
  assert.match(net.revokeError ?? '', /fetch failed/)

  const h2 = createHarness()
  await seedMailbox(h2, 'not-encrypted')
  const mailbox2 = h2.load<Mailbox>('lib/email/mailbox/gmail.js')
  const bad = await mailbox2.disconnectGmail('snd1')
  assert.equal(bad.disconnected, true)
  assert.equal(bad.googleGrantRevoked, false)
  assert.match(bad.revokeError ?? '', /could not be decrypted/)
  assert.equal(h2.prisma.mailboxConnection.rows.length, 0)
})

test('#17 already-invalid token counts as revoked; no connection is a no-op', async () => {
  const h = createHarness()
  await seedMailbox(h)
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: 'invalid_token' }), { status: 400 })) as typeof fetch
  const mailbox = h.load<Mailbox>('lib/email/mailbox/gmail.js')
  assert.deepEqual(await mailbox.disconnectGmail('snd1'), {
    disconnected: true,
    googleGrantRevoked: true,
  })
  assert.deepEqual(await mailbox.disconnectGmail('snd1'), {
    disconnected: false,
    googleGrantRevoked: false,
  })
})

// ── #18 granted scope / verified email ──────────────────────────────────────

test('#18 scope validation requires gmail.send in the granted scope', async () => {
  const h = createHarness()
  const mailbox = h.load<Mailbox>('lib/email/mailbox/gmail.js')
  assert.equal(
    mailbox.grantedScopeIncludesGmailSend(
      'openid email https://www.googleapis.com/auth/gmail.send',
    ),
    true,
  )
  assert.equal(mailbox.grantedScopeIncludesGmailSend('openid email'), false)
  assert.equal(mailbox.grantedScopeIncludesGmailSend(''), false)
  // A lookalike scope is not the send scope.
  assert.equal(
    mailbox.grantedScopeIncludesGmailSend('https://www.googleapis.com/auth/gmail.sendonly'),
    false,
  )
})

test('#18 token exchange reports the granted scope honestly, never the requested one', async () => {
  const h = createHarness()
  const mailbox = h.load<Mailbox>('lib/email/mailbox/gmail.js')
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({ access_token: 'at', refresh_token: 'rt', scope: 'openid email' }),
      { status: 200 },
    )) as typeof fetch
  const tokens = await mailbox.exchangeCodeForTokens(mailbox.gmailConfig()!, 'code', 'verifier')
  assert.equal(tokens.scope, 'openid email')

  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ access_token: 'at', refresh_token: 'rt' }), {
      status: 200,
    })) as typeof fetch
  const noScope = await mailbox.exchangeCodeForTokens(mailbox.gmailConfig()!, 'code', 'verifier')
  assert.equal(noScope.scope, '', 'missing scope stays missing so validation rejects it')
})

test('#18 userinfo identity carries email_verified through', async () => {
  const h = createHarness()
  const mailbox = h.load<Mailbox>('lib/email/mailbox/gmail.js')
  const stub = (body: unknown) => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(body), { status: 200 })) as typeof fetch
  }
  stub({ email: 'Ann@Example.invalid', email_verified: true })
  assert.deepEqual(await mailbox.fetchGoogleIdentity('at'), {
    email: 'ann@example.invalid',
    emailVerified: true,
  })
  stub({ email: 'ann@example.invalid', email_verified: false })
  assert.equal((await mailbox.fetchGoogleIdentity('at')).emailVerified, false)
  stub({ email: 'ann@example.invalid' })
  assert.equal((await mailbox.fetchGoogleIdentity('at')).emailVerified, false)
})

/** Drives the real callback route with Google stubbed at fetch. */
async function runCallback(google: {
  scope: string
  email: string
  emailVerified: boolean
}) {
  const h = createHarness()
  await seedBasics(h.prisma)
  // snd1 is owner-sender@example.com, owned by owner1.
  const authPath = path.join(BUILD, 'lib/auth/withAuth.js')
  require.cache[authPath] = {
    id: authPath,
    filename: authPath,
    loaded: true,
    exports: {
      withAuth:
        (handler: (req: NextRequest, ctx: unknown) => Promise<Response>) =>
        (req: NextRequest) =>
          handler(req, { userId: 'owner1', workspaceId: 'ws1' }),
    },
  } as NodeJS.Module

  const mailbox = h.load<Mailbox>('lib/email/mailbox/gmail.js')
  const flow = mailbox.createOAuthFlow('owner1', 'snd1')

  const calls: string[] = []
  globalThis.fetch = (async (url: string) => {
    calls.push(String(url))
    if (String(url).includes('/token')) {
      return new Response(
        JSON.stringify({ access_token: 'at', refresh_token: 'rt-new', scope: google.scope }),
        { status: 200 },
      )
    }
    if (String(url).includes('/userinfo')) {
      return new Response(
        JSON.stringify({ email: google.email, email_verified: google.emailVerified }),
        { status: 200 },
      )
    }
    if (String(url).includes('/revoke')) return new Response(null, { status: 200 })
    throw new Error(`unexpected fetch ${url}`)
  }) as typeof fetch

  const route = h.load<typeof import('@/app/api/mailbox/gmail/callback/route')>(
    'app/api/mailbox/gmail/callback/route.js',
  )
  const req = new NextRequest(
    `http://localhost/api/mailbox/gmail/callback?code=code-1&state=${encodeURIComponent(flow.state)}`,
    { headers: { cookie: `gmail_oauth=${flow.cookieValue}` } },
  )
  const res = await route.GET(req)
  return { h, calls, location: res.headers.get('location') ?? '' }
}

const FULL_SCOPE = 'openid email https://www.googleapis.com/auth/gmail.send'

test('#18 callback rejects a grant without gmail.send and revokes it', async () => {
  const { h, calls, location } = await runCallback({
    scope: 'openid email',
    email: 'owner-sender@example.com',
    emailVerified: true,
  })
  assert.match(location, /mailbox=scope-not-granted/)
  assert.equal(h.prisma.mailboxConnection.rows.length, 0, 'no connection stored')
  assert.ok(calls.some((u) => u.includes('/revoke')), 'rejected grant revoked at Google')
})

test('#18 callback rejects an unverified Google email and revokes the grant', async () => {
  const { h, calls, location } = await runCallback({
    scope: FULL_SCOPE,
    email: 'owner-sender@example.com',
    emailVerified: false,
  })
  assert.match(location, /mailbox=email-not-verified/)
  assert.equal(h.prisma.mailboxConnection.rows.length, 0)
  assert.ok(calls.some((u) => u.includes('/revoke')))
})

test('#18 callback rejects a verified email that is not the sender, revoking the grant', async () => {
  const { h, calls, location } = await runCallback({
    scope: FULL_SCOPE,
    email: 'someone-else@example.com',
    emailVerified: true,
  })
  assert.match(location, /mailbox=email-mismatch/)
  assert.equal(h.prisma.mailboxConnection.rows.length, 0)
  assert.ok(calls.some((u) => u.includes('/revoke')))
})

test('#18 callback accepts scope + verified matching email and stores the connection', async () => {
  const { h, calls, location } = await runCallback({
    scope: FULL_SCOPE,
    email: 'owner-sender@example.com',
    emailVerified: true,
  })
  assert.match(location, /mailbox=connected/)
  assert.equal(h.prisma.mailboxConnection.rows.length, 1)
  assert.ok(!calls.some((u) => u.includes('/revoke')), 'accepted grant is not revoked')
})

// ── #23 enforced limits ─────────────────────────────────────────────────────

test('#23 effective limit is min(dailyLimit, warmup ramp)', () => {
  assert.equal(warmupDailyCap('COLD'), 10)
  assert.equal(warmupDailyCap('WARMING'), 25)
  assert.equal(warmupDailyCap('WARM'), Number.POSITIVE_INFINITY)
  assert.equal(warmupDailyCap(undefined), 10, 'unknown status fails safe to COLD')
  assert.equal(effectiveSenderDailyLimit({ dailyLimit: 200, warmupStatus: 'COLD' }), 10)
  assert.equal(effectiveSenderDailyLimit({ dailyLimit: 200, warmupStatus: 'WARMING' }), 25)
  assert.equal(effectiveSenderDailyLimit({ dailyLimit: 200, warmupStatus: 'WARM' }), 200)
  assert.equal(effectiveSenderDailyLimit({ dailyLimit: 3, warmupStatus: 'WARM' }), 3)
  assert.equal(effectiveSenderDailyLimit({ dailyLimit: 3, warmupStatus: 'COLD' }), 3)
  assert.equal(effectiveSenderDailyLimit({ dailyLimit: 0, warmupStatus: 'WARM' }), 0)
})

async function dispatchAs(
  dispatch: Dispatch,
  ownerId: string,
  leadId: string,
  key: string,
  campaignId?: string,
) {
  return dispatch.dispatchOutreach({
    workspaceId: 'ws1',
    brandId: 'brand1',
    ownerId,
    leadId,
    senderAccountId: 'snd1',
    subject: 'Hello',
    body: 'Body',
    source: (campaignId ? 'CAMPAIGN' : 'MANUAL') as never,
    campaignId: campaignId ?? null,
    idempotencyKey: key,
  })
}

test('#23 sender dailyLimit is shared across users, not per user', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  // WARM sender with a small configured limit: 3/day for the account total.
  await h.prisma.senderAccount.update({
    where: { id: 'snd1' },
    data: { dailyLimit: 3, warmupStatus: 'WARM' },
  })
  await h.prisma.lead.create({
    data: {
      id: 'lead-admin', brandId: 'brand1', firstName: 'Al', lastName: 'Ad',
      email: 'al@example.com', normalizedEmail: 'al@example.com', company: 'Co',
      ownerId: 'admin1', workspaceId: 'ws1', unsubscribed: false,
      emailStatus: 'ok', stage: 'NEW',
    },
  })
  const dispatch = h.load<Dispatch>('lib/server/dispatch.js')

  assert.equal((await dispatchAs(dispatch, 'owner1', 'lead1', 'sh-1')).ok, true)
  assert.equal((await dispatchAs(dispatch, 'owner1', 'lead1', 'sh-2')).ok, true)
  // A different user through the same sender draws on the same allowance.
  assert.equal((await dispatchAs(dispatch, 'admin1', 'lead-admin', 'sh-3')).ok, true)
  const fourth = await dispatchAs(dispatch, 'admin1', 'lead-admin', 'sh-4')
  assert.equal(fourth.ok, false)
  assert.equal(fourth.reason, 'SENDER_THRESHOLD_REACHED')
  assert.match(fourth.error ?? '', /daily limit of 3/)
  assert.equal(h.provider.calls.length, 3, 'provider never called past the cap')
  assert.equal(h.prisma.senderAccountDayUsage.rows.length, 1, 'one shared counter row')
  assert.equal(h.prisma.senderAccountDayUsage.rows[0]!['count'], 3)
})

test('#23 warmup ramp binds below a high dailyLimit; WARM lifts it', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  // snd1: dailyLimit 200. COLD ramp caps at 10 (covered elsewhere); here the
  // eligibility check must report the ramp limit, then the WARM limit.
  const policy = h.load<typeof import('@/lib/server/senderPolicy')>(
    'lib/server/senderPolicy.js',
  )
  const check = () =>
    policy.checkSenderEligibility({
      senderAccountId: 'snd1', ownerId: 'owner1', workspaceId: 'ws1',
      brandId: 'brand1', timezone: 'UTC',
    })
  assert.equal((await check()).dailyLimit, 10)
  await h.prisma.senderAccount.update({
    where: { id: 'snd1' },
    data: { warmupStatus: 'WARMING' },
  })
  assert.equal((await check()).dailyLimit, 25)
  await h.prisma.senderAccount.update({
    where: { id: 'snd1' },
    data: { warmupStatus: 'WARM' },
  })
  assert.equal((await check()).dailyLimit, 200)
})

async function seedCampaign(h: Harness, dailyLimit: number, leadIds: string[]) {
  const approval = h.load<typeof import('@/lib/server/campaignApproval')>(
    'lib/server/campaignApproval.js',
  )
  const campaign = {
    id: 'camp1', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1',
    name: 'Camp', subject: 'Hello', body: 'Body', status: 'ACTIVE',
    dailyLimit, followUpDays: 3, fromEmail: 'owner-sender@example.com',
    senderAccountId: 'snd1', templateId: null, sent: 0, opened: 0,
    replied: 0, bounced: 0, approvedAt: new Date(), approvedById: 'owner1',
    approvedSnapshot: '',
  }
  await h.prisma.campaign.create({ data: campaign })
  for (const leadId of leadIds) {
    await h.prisma.campaignLead.create({
      data: { id: `cl-${leadId}`, campaignId: 'camp1', leadId, brandId: 'brand1', status: 'PENDING' },
    })
  }
  // Dispatch checks the v2 snapshot (recipients + sender identity + provider),
  // so stamp it the same way approval does, after enrolment exists.
  campaign.approvedSnapshot = await approval.campaignSnapshotFor(h.prisma as never, campaign)
  await h.prisma.campaign.update({
    where: { id: 'camp1' },
    data: { approvedSnapshot: campaign.approvedSnapshot },
  })
}

async function seedLead(h: Harness, id: string) {
  await h.prisma.lead.create({
    data: {
      id, brandId: 'brand1', firstName: 'L', lastName: id,
      email: `${id}@example.com`, normalizedEmail: `${id}@example.com`,
      company: 'Co', ownerId: 'owner1', workspaceId: 'ws1',
      unsubscribed: false, emailStatus: 'ok', stage: 'NEW',
    },
  })
}

test('#23 campaign dailyLimit is enforced and does not consume sender capacity when refused', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await h.prisma.senderAccount.update({
    where: { id: 'snd1' },
    data: { dailyLimit: 200, warmupStatus: 'WARM' },
  })
  await seedLead(h, 'lead2')
  await seedLead(h, 'lead3')
  await seedCampaign(h, 2, ['lead1', 'lead2', 'lead3'])
  const dispatch = h.load<Dispatch>('lib/server/dispatch.js')

  assert.equal((await dispatchAs(dispatch, 'owner1', 'lead1', 'c-1', 'camp1')).ok, true)
  assert.equal((await dispatchAs(dispatch, 'owner1', 'lead2', 'c-2', 'camp1')).ok, true)
  const third = await dispatchAs(dispatch, 'owner1', 'lead3', 'c-3', 'camp1')
  assert.equal(third.ok, false)
  assert.equal(third.reason, 'CAMPAIGN_DAILY_LIMIT_REACHED')
  assert.equal(h.provider.calls.length, 2)
  assert.equal(h.prisma.campaignDayUsage.rows[0]!['count'], 2)
  assert.equal(
    h.prisma.senderAccountDayUsage.rows[0]!['count'],
    2,
    'the refused campaign send gave its sender reservation back',
  )

  // A non-campaign send still fits: only the campaign counter is exhausted.
  assert.equal((await dispatchAs(dispatch, 'owner1', 'lead3', 'm-1')).ok, true)
})

test('#23 campaign dispatcher stops at the daily limit and leaves leads PENDING', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await h.prisma.senderAccount.update({
    where: { id: 'snd1' },
    data: { dailyLimit: 200, warmupStatus: 'WARM' },
  })
  await seedLead(h, 'lead2')
  await seedLead(h, 'lead3')
  await seedCampaign(h, 1, ['lead1', 'lead2', 'lead3'])

  const dispatcher = h.load<typeof import('@/lib/email/dispatcher')>(
    'lib/email/dispatcher.js',
  )
  const result = await dispatcher.dispatchCampaign('camp1', 'owner1')
  assert.equal(result.sent, 1)
  assert.equal(result.failed, 0)
  assert.equal(result.limitReached, 'campaign')
  const statuses = h.prisma.campaignLead.rows.map((r) => r['status']).sort()
  assert.deepEqual(statuses, ['PENDING', 'PENDING', 'SENT'], 'unreached leads are not burned')
})

test('#23 quota reservation is atomic-shaped: cap holds and release floors at zero', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const quota = h.load<typeof import('@/lib/server/quota')>('lib/server/quota.js')
  const q = {
    sender: { workspaceId: 'ws1', senderAccountId: 'snd1', day: '2026-01-01', limit: 2 },
    campaign: { workspaceId: 'ws1', campaignId: 'camp1', day: '2026-01-01', limit: 1 },
  }
  assert.equal((await quota.reserveDispatchCapacity(q)).ok, true)
  const refused = await quota.reserveDispatchCapacity(q)
  assert.equal(refused.ok, false)
  assert.equal(refused.scope, 'campaign')
  assert.equal(
    h.prisma.senderAccountDayUsage.rows[0]!['count'],
    1,
    'campaign refusal released the sender unit',
  )
  await quota.releaseDispatchCapacity(q)
  await quota.releaseDispatchCapacity(q)
  assert.equal(h.prisma.senderAccountDayUsage.rows[0]!['count'], 0, 'release floors at zero')
  assert.equal(h.prisma.campaignDayUsage.rows[0]!['count'], 0)
})

// ── #26 provider timeouts + ambiguity ───────────────────────────────────────

test('#26 classification: 5xx/408 ambiguous, definite 4xx not', () => {
  assert.equal(isAmbiguousProviderStatus(500), true)
  assert.equal(isAmbiguousProviderStatus(502), true)
  assert.equal(isAmbiguousProviderStatus(408), true)
  assert.equal(isAmbiguousProviderStatus(400), false)
  assert.equal(isAmbiguousProviderStatus(401), false)
  assert.equal(isAmbiguousProviderStatus(422), false)
  assert.equal(isAmbiguousProviderStatus(429), false)
  assert.equal(isAmbiguousProviderError(new Error('ETIMEDOUT socket hang up')), true)
  assert.equal(isAmbiguousProviderError(new SyntaxError('Unexpected token')), true)
  assert.equal(isAmbiguousProviderError(new Error('Invalid recipient')), false)
  assert.ok(PROVIDER_TIMEOUT_MS < 120_000, 'timeout sits well below the 2-minute lease')
})

test('#26 providerTimeoutSignal actually aborts', async () => {
  const signal = providerTimeoutSignal(10)
  assert.equal(signal.aborted, false)
  await new Promise((resolve) => signal.addEventListener('abort', resolve))
  assert.equal(signal.aborted, true)
})

function stubFetch(handler: (url: string, init?: RequestInit) => Promise<Response>) {
  const inits: Array<RequestInit | undefined> = []
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    inits.push(init)
    return handler(String(url), init)
  }) as typeof fetch
  return inits
}

test('#26 Brevo: 5xx and malformed success are ambiguous, 4xx definite, signal sent', async () => {
  let inits = stubFetch(async () =>
    new Response(JSON.stringify({ message: 'boom' }), { status: 500 }))
  let out = await sendViaBrevo(message)
  assert.equal(out.success, false)
  assert.equal(out.ambiguous, true, 'Brevo 5xx must not fail over')
  assert.ok(inits[0]?.signal instanceof AbortSignal, 'timeout signal on the fetch')

  stubFetch(async () =>
    new Response(JSON.stringify({ message: 'bad sender' }), { status: 400 }))
  out = await sendViaBrevo(message)
  assert.equal(out.ambiguous, undefined, 'definite 4xx may fail over')

  stubFetch(async () => new Response('not json', { status: 201 }))
  out = await sendViaBrevo(message)
  assert.equal(out.success, false)
  assert.equal(out.ambiguous, true, 'malformed success body is uncertain')

  stubFetch(async () => new Response(JSON.stringify({}), { status: 201 }))
  out = await sendViaBrevo(message)
  assert.equal(out.ambiguous, true, 'success without messageId is uncertain')

  stubFetch(async () =>
    new Response(JSON.stringify({ messageId: '<b1@brevo>' }), { status: 201 }))
  out = await sendViaBrevo(message)
  assert.deepEqual(out, { success: true, providerMessageId: '<b1@brevo>' })

  stubFetch(async () => { throw new Error('fetch failed') })
  out = await sendViaBrevo(message)
  assert.equal(out.ambiguous, true)
})

test('#26 Resend: 5xx/malformed success ambiguous, 4xx definite, signal reaches fetch', async () => {
  const inits = stubFetch(async () =>
    new Response(
      JSON.stringify({ name: 'application_error', message: 'boom', statusCode: 500 }),
      { status: 500, headers: { 'content-type': 'application/json' } },
    ))
  let out = await sendViaResend(message)
  assert.equal(out.success, false)
  assert.equal(out.ambiguous, true, 'Resend 5xx must not fail over')
  assert.ok(
    inits[0]?.signal instanceof AbortSignal,
    'AbortSignal forwarded through the SDK into the fetch init',
  )

  stubFetch(async () =>
    new Response(
      JSON.stringify({ name: 'validation_error', message: 'bad', statusCode: 422 }),
      { status: 422, headers: { 'content-type': 'application/json' } },
    ))
  out = await sendViaResend(message)
  assert.equal(out.ambiguous, undefined, 'definite 4xx may fail over')

  stubFetch(async () => new Response('not json', { status: 200 }))
  out = await sendViaResend(message)
  assert.equal(out.success, false)
  assert.equal(out.ambiguous, true, 'malformed success is uncertain')

  stubFetch(async () =>
    new Response(JSON.stringify({}), {
      status: 200, headers: { 'content-type': 'application/json' },
    }))
  out = await sendViaResend(message)
  assert.equal(out.ambiguous, true, 'success without id is uncertain')

  stubFetch(async () =>
    new Response(JSON.stringify({ id: 'r-1' }), {
      status: 200, headers: { 'content-type': 'application/json' },
    }))
  out = await sendViaResend(message)
  assert.deepEqual(out, { success: true, providerMessageId: 'r-1' })
})

test('#26 Gmail: send 5xx/malformed success ambiguous, 4xx definite, refresh failure definite', async () => {
  const h = createHarness()
  await seedMailbox(h)
  const provider = h.load<GmailProvider>('lib/email/providers/gmail.js')
  const send = () => provider.sendViaGmail({ ...message, mailboxConnectionId: 'mc1' })

  const gmailStub = (sendResponse: () => Promise<Response>) => {
    const inits: Array<RequestInit | undefined> = []
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      inits.push(init)
      if (String(url).includes('oauth2.googleapis.com')) {
        return new Response(JSON.stringify({ access_token: 'at' }), { status: 200 })
      }
      return sendResponse()
    }) as typeof fetch
    return inits
  }

  let inits = gmailStub(async () =>
    new Response(JSON.stringify({ error: { message: 'boom' } }), { status: 500 }))
  let out = await send()
  assert.equal(out.ambiguous, true, 'Gmail 5xx is uncertain')
  assert.ok(inits.every((i) => i?.signal instanceof AbortSignal), 'signal on refresh and send')

  gmailStub(async () =>
    new Response(JSON.stringify({ error: { message: 'bad' } }), { status: 400 }))
  out = await send()
  assert.equal(out.ambiguous, undefined, 'definite 4xx')

  gmailStub(async () => new Response('not json', { status: 200 }))
  out = await send()
  assert.equal(out.ambiguous, true, 'malformed success is uncertain')

  // Refresh network failure: the send call was never made, so definite.
  let sendCalls = 0
  globalThis.fetch = (async (url: string) => {
    if (String(url).includes('oauth2.googleapis.com')) throw new Error('fetch failed')
    sendCalls++
    return new Response(JSON.stringify({ id: 'g1' }), { status: 200 })
  }) as typeof fetch
  out = await send()
  assert.equal(out.success, false)
  assert.equal(out.ambiguous, undefined, 'nothing was sent, so not uncertain')
  assert.equal(sendCalls, 0)
})

// ── #27 unsubscribe token on failed/uncertain logs ──────────────────────────

test('#27 failed and uncertain EmailLog rows keep the unsubscribe token', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const dispatch = h.load<Dispatch>('lib/server/dispatch.js')

  h.provider.behaviour = 'reject'
  const failed = await dispatchAs(dispatch, 'owner1', 'lead1', 'u-failed')
  assert.equal(failed.outcome, 'FAILED')
  const failedLog = h.prisma.emailLog.rows.find((r) => r['id'] === failed.emailLogId)!
  assert.ok(failedLog['unsubscribeToken'], 'failed row stores the token')
  assert.equal(
    failedLog['unsubscribeToken'],
    h.provider.calls[0]!.unsubscribeToken,
    'stored token is the one the headers carried',
  )

  h.provider.behaviour = 'timeout'
  const uncertain = await dispatchAs(dispatch, 'owner1', 'lead1', 'u-uncertain')
  assert.equal(uncertain.outcome, 'UNCERTAIN')
  const uncertainLog = h.prisma.emailLog.rows.find((r) => r['id'] === uncertain.emailLogId)!
  assert.ok(uncertainLog['unsubscribeToken'], 'uncertain row stores the token')
  assert.equal(uncertainLog['unsubscribeToken'], h.provider.calls[1]!.unsubscribeToken)
})
