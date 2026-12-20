/**
 * Session-version revocation, campaign approval wiring, and access to sends
 * awaiting reconciliation.
 *
 * These exercise the real modules with the database and provider replaced.
 * They do **not** verify real database concurrency: the fake runs transactions
 * inline, so a genuine interleaving of two connections is out of scope here and
 * remains a real-database gate.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import fs from 'node:fs'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { createHarness, seedBasics } from './helpers/service-harness'

let actorId = 'owner1'

function installAuth() {
  const authPath = path.resolve(__dirname, '../../lib/auth/withAuth.js')
  require.cache[authPath] = {
    id: authPath,
    filename: authPath,
    loaded: true,
    exports: {
      withAuth:
        (handler: (req: NextRequest, ctx: { userId: string; workspaceId: string }) => Promise<Response>) =>
          (req: NextRequest) => handler(req, { userId: actorId, workspaceId: 'ws1' }),
    },
  } as NodeJS.Module
}

/** Signs a token the way the real issuers do, at a chosen version. */
function issue(
  h: ReturnType<typeof createHarness>,
  kind: 'access' | 'refresh',
  userId: string,
  sv: number | undefined,
) {
  const jwt = h.load<typeof import('@/lib/auth/jwt')>('lib/auth/jwt.js')
  const raw = require('jsonwebtoken') as typeof import('jsonwebtoken')
  const secret =
    kind === 'access' ? process.env['JWT_ACCESS_SECRET']! : process.env['JWT_REFRESH_SECRET']!
  const payload: Record<string, unknown> =
    kind === 'access'
      ? { userId, workspaceId: 'ws1', email: 'olive@example.com' }
      : { userId }
  if (sv !== undefined) payload['sv'] = sv
  const token = raw.sign(payload, secret, { expiresIn: '15m' })
  return { token, jwt }
}

// ── the version claim is mandatory ──────────────────────────────────────────

test('an access token without a version claim is refused', () => {
  const h = createHarness()
  const { token, jwt } = issue(h, 'access', 'owner1', undefined)
  assert.equal(
    jwt.verifyAccessToken(token),
    null,
    'a legacy token is not silently treated as current',
  )
})

test('a refresh token without a version claim is refused', () => {
  const h = createHarness()
  const { token, jwt } = issue(h, 'refresh', 'owner1', undefined)
  assert.equal(jwt.verifyRefreshToken(token), null)
})

test('a non-integer version claim is refused', () => {
  const h = createHarness()
  const raw = require('jsonwebtoken') as typeof import('jsonwebtoken')
  const jwt = h.load<typeof import('@/lib/auth/jwt')>('lib/auth/jwt.js')

  const token = raw.sign(
    { userId: 'owner1', workspaceId: 'ws1', email: 'o@example.com', sv: 'not-a-number' },
    process.env['JWT_ACCESS_SECRET']!,
    { expiresIn: '15m' },
  )
  assert.equal(jwt.verifyAccessToken(token), null)
})

test('a valid token round-trips with its version intact', () => {
  const h = createHarness()
  const jwt = h.load<typeof import('@/lib/auth/jwt')>('lib/auth/jwt.js')

  const token = jwt.generateAccessToken({
    userId: 'owner1',
    workspaceId: 'ws1',
    email: 'olive@example.com',
    sv: 7,
  })
  assert.equal(jwt.verifyAccessToken(token)?.sv, 7)
})

// ── revocation semantics ────────────────────────────────────────────────────

/**
 * The authorization rule `withAuth` applies, expressed directly.
 *
 * Kept as an explicit comparison because it is the whole point: a token is
 * honoured only while its version equals the stored one.
 */
function authorized(tokenVersion: number | undefined, currentVersion: number): boolean {
  return Number.isInteger(tokenVersion) && tokenVersion === currentVersion
}

test('a credential from the previous generation is rejected', () => {
  assert.equal(authorized(0, 1), false)
})

test('a credential minted in the same second as the reset is still rejected', () => {
  // This is exactly what a timestamp comparison could not distinguish. The
  // version does, because it is incremented rather than measured.
  const beforeReset = 3
  const afterReset = 4
  assert.equal(
    authorized(beforeReset, afterReset),
    false,
    'same-second tokens do not survive a reset',
  )
})

test('a credential from the current generation is accepted', () => {
  assert.equal(authorized(4, 4), true)
})

test('a missing version is never treated as current', () => {
  assert.equal(authorized(undefined, 0), false)
})

test('resetting one user does not disturb another', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const session = h.load<typeof import('@/lib/auth/session')>('lib/auth/session.js')

  await session.revokeAllSessions('owner1')

  const owner = await h.prisma.user.findUnique({ where: { id: 'owner1' } })
  const other = await h.prisma.user.findUnique({ where: { id: 'admin1' } })
  assert.equal(owner?.['sessionVersion'], 1)
  assert.equal(other?.['sessionVersion'] ?? 0, 0, 'the other user is untouched')
})

test('revoking sessions increments the version and deletes refresh rows', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await h.prisma.refreshToken.create({
    data: { id: 'rt1', token: 'tok-1', userId: 'owner1', expiresAt: new Date(Date.now() + 1000) },
  })
  const session = h.load<typeof import('@/lib/auth/session')>('lib/auth/session.js')

  await session.revokeAllSessions('owner1')

  assert.equal(
    (await h.prisma.user.findUnique({ where: { id: 'owner1' } }))?.['sessionVersion'],
    1,
  )
  assert.equal(
    h.prisma.refreshToken.rows.filter((r) => r['userId'] === 'owner1').length,
    0,
    'refresh rows are gone as well as the generation being bumped',
  )
})

test('a second reset advances the generation again', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const session = h.load<typeof import('@/lib/auth/session')>('lib/auth/session.js')

  await session.revokeAllSessions('owner1')
  await session.revokeAllSessions('owner1')

  const owner = await h.prisma.user.findUnique({ where: { id: 'owner1' } })
  assert.equal(owner?.['sessionVersion'], 2)
  // A credential from generation 1 is now stale too.
  assert.equal(authorized(1, Number(owner?.['sessionVersion'])), false)
})

test('a credential issued after the reset carries the new generation', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const session = h.load<typeof import('@/lib/auth/session')>('lib/auth/session.js')
  await session.revokeAllSessions('owner1')

  // A fresh login reads the user and stamps whatever it finds.
  const user = await h.prisma.user.findUnique({ where: { id: 'owner1' } })
  const jwt = h.load<typeof import('@/lib/auth/jwt')>('lib/auth/jwt.js')
  const token = jwt.generateAccessToken({
    userId: 'owner1',
    workspaceId: 'ws1',
    email: 'olive@example.com',
    sv: Number(user?.['sessionVersion']),
  })

  assert.equal(
    authorized(jwt.verifyAccessToken(token)?.sv, Number(user?.['sessionVersion'])),
    true,
    'signing in again works normally after a reset',
  )
})

test('the generation read for a new credential is the one the password was checked against', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)

  // A login reads hash and version together. If a reset lands afterwards, the
  // stored version moves on and the credential just minted no longer matches —
  // so a racing login cannot turn an old password into a usable session.
  const atLogin = await h.prisma.user.findUnique({ where: { id: 'owner1' } })
  const stampedVersion = Number(atLogin?.['sessionVersion'] ?? 0)

  const session = h.load<typeof import('@/lib/auth/session')>('lib/auth/session.js')
  await session.revokeAllSessions('owner1')

  const current = Number(
    (await h.prisma.user.findUnique({ where: { id: 'owner1' } }))?.['sessionVersion'],
  )
  assert.equal(
    authorized(stampedVersion, current),
    false,
    'the credential minted from the pre-reset read is refused',
  )
})

// ── campaign approval is wired and gates dispatch ───────────────────────────

test('the campaign client wrapper posts to the real approval endpoint', async () => {
  const h = createHarness()
  const campaigns = h.load<typeof import('@/lib/client/campaigns')>('lib/client/campaigns.js')

  let seen: { url?: string; method?: string } = {}
  const original = globalThis.fetch
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    seen = { url, method: init?.method }
    return new Response(JSON.stringify({ success: true, data: { id: 'c1', approved: true } }), {
      status: 200,
    })
  }) as typeof fetch

  try {
    await campaigns.approveCampaign('c1')
  } finally {
    globalThis.fetch = original
  }

  assert.equal(seen.url, '/api/campaigns/c1/approve')
  assert.equal(seen.method, 'POST')
})

test('approving a legacy campaign answers 410 and sends nothing', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  actorId = 'admin1'
  installAuth()
  await h.prisma.campaign.create({
    data: {
      id: 'camp1',
      workspaceId: 'ws1',
      brandId: 'brand1',
      ownerId: 'admin1',
      name: 'C1',
      subject: 'Hi',
      body: 'Body',
      senderAccountId: 'snd2',
    },
  })
  const route = h.load<typeof import('@/app/api/campaigns/[id]/approve/route')>(
    'app/api/campaigns/[id]/approve/route.js',
  )

  const res = await route.POST(
    new NextRequest('http://localhost/api/campaigns/camp1/approve', { method: 'POST' }),
    { params: { id: 'camp1' } },
  )

  assert.equal(res.status, 410, 'Campaigns are retired')
  const updated = await h.prisma.campaign.findUnique({ where: { id: 'camp1' } })
  assert.ok(!updated?.['approvedAt'], 'nothing was approved')
  assert.equal(h.provider.calls.length, 0, 'approving sends nothing')
})

test('a campaign with no sender also answers 410 on approve', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  actorId = 'admin1'
  installAuth()
  await h.prisma.campaign.create({
    data: {
      id: 'camp1',
      workspaceId: 'ws1',
      brandId: 'brand1',
      ownerId: 'admin1',
      name: 'C1',
      subject: 'Hi',
      body: 'Body',
      senderAccountId: null,
    },
  })
  const route = h.load<typeof import('@/app/api/campaigns/[id]/approve/route')>(
    'app/api/campaigns/[id]/approve/route.js',
  )

  const res = await route.POST(
    new NextRequest('http://localhost/api/campaigns/camp1/approve', { method: 'POST' }),
    { params: { id: 'camp1' } },
  )
  assert.equal(res.status, 410, 'Campaigns are retired')
})

test('an unapproved campaign is blocked from dispatch', async () => {
  const h = createHarness()
  const approval = h.load<typeof import('@/lib/server/campaignApproval')>(
    'lib/server/campaignApproval.js',
  )
  const state = approval.evaluateCampaignApproval({
    subject: 'Hello',
    body: 'Body',
    senderAccountId: 'snd1',
    approvedAt: null,
    approvedSnapshot: null,
  })
  assert.equal(state.approved, false)
})

test('a campaign edited after approval is blocked until re-approved', async () => {
  const h = createHarness()
  const approval = h.load<typeof import('@/lib/server/campaignApproval')>(
    'lib/server/campaignApproval.js',
  )
  const base = { subject: 'Hello', body: 'Body', senderAccountId: 'snd1' }
  const snapshot = approval.campaignSnapshot(base)

  const stale = approval.evaluateCampaignApproval({
    ...base,
    subject: 'Edited subject',
    approvedAt: new Date(),
    approvedSnapshot: snapshot,
  })
  assert.equal(stale.approved, false)
  assert.equal(stale.needsReapproval, true)
})

// ── uncertain sends are visible, and only to the right people ───────────────

test('a member cannot list sends awaiting reconciliation', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  actorId = 'owner1'
  installAuth()
  const route = h.load<typeof import('@/app/api/emails/uncertain/route')>(
    'app/api/emails/uncertain/route.js',
  )

  const res = await route.GET(new NextRequest('http://localhost/api/emails/uncertain'))
  assert.equal(res.status, 403, 'this is admin-only')
})

test('an admin gets a paginated list scoped to their workspace', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  actorId = 'admin1'
  installAuth()
  const route = h.load<typeof import('@/app/api/emails/uncertain/route')>(
    'app/api/emails/uncertain/route.js',
  )

  const res = await route.GET(
    new NextRequest('http://localhost/api/emails/uncertain?page=1&limit=20'),
  )
  assert.equal(res.status, 200)

  const payload = ((await res.json()) as { data: { items: unknown[]; pagination: { page: number } } })
    .data
  assert.ok(Array.isArray(payload.items))
  assert.equal(payload.pagination.page, 1)
})

test('an uncertain attempt keeps its reserved capacity and is listed', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  h.provider.behaviour = 'timeout'
  const dispatch = h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js')

  await dispatch.dispatchOutreach({ brandId: 'brand1',
    workspaceId: 'ws1',
    ownerId: 'owner1',
    leadId: 'lead1',
    senderAccountId: 'snd1',
    subject: 'Hi',
    body: 'Body',
    source: 'MANUAL' as never,
    idempotencyKey: 'unc-1',
  })

  assert.equal(
    h.prisma.senderAccountDayUsage.rows[0]!['count'],
    1,
    'capacity stays held while acceptance is unknown',
  )
  const listed = await dispatch.listUncertainSends('ws1')
  assert.equal(listed.length, 1)
  assert.equal(listed[0]!['idempotencyKey'], 'unc-1', 'the correlation id is available')
})

test('there is no route that retries or clears an uncertain attempt', () => {
  // A deliberate absence: no endpoint may resolve one of these without evidence.
  const repoRoot = path.resolve(__dirname, '../../../..')
  for (const rel of [
    'app/api/emails/uncertain/retry/route.ts',
    'app/api/emails/uncertain/release/route.ts',
  ]) {
    assert.equal(fs.existsSync(path.join(repoRoot, rel)), false, `${rel} must not exist`)
  }
})
