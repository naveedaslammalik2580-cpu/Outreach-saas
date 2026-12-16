/**
 * Medium batch 2 — auth findings #5–#10.
 *
 * Behavioural where the harness allows it (real route/module code, fake DB);
 * source assertions pin the parts whose proof is structural (cookie-only
 * bodies, ctx sourced from the DB row, migration columns). Atomicity of the
 * rate-limit upsert and refresh rotation under true concurrency is Postgres
 * row locking and remains a real-database gate, as elsewhere in this suite.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { NextRequest } from 'next/server'
import { createHarness, seedBasics } from './helpers/service-harness'
import { getClientIp } from '@/lib/api/request'
import { comparePasswordAgainstDummy, hashPassword } from '@/lib/auth/password'
import { hashAuthToken } from '@/lib/auth/tokenHash'

const read = (p: string) => readFileSync(p, 'utf8')

function req(headers: Record<string, string> = {}, url = 'http://localhost/api/x'): NextRequest {
  return new NextRequest(url, { headers })
}

function withEnv(vars: Record<string, string | undefined>, fn: () => void): void {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]))
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  try {
    fn()
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

// ── #8 trusted-proxy client IP ──────────────────────────────────────────────

test('#8 forwarding headers are ignored by default', () => {
  withEnv({ TRUSTED_PROXY: undefined, VERCEL: undefined }, () => {
    assert.equal(
      getClientIp(req({ 'x-forwarded-for': '1.2.3.4', 'x-real-ip': '5.6.7.8' })),
      'unknown',
    )
  })
  withEnv({ TRUSTED_PROXY: 'none', VERCEL: undefined }, () => {
    assert.equal(getClientIp(req({ 'x-forwarded-for': '1.2.3.4' })), 'unknown')
  })
})

test('#8 hop-count mode ignores client-prepended entries', () => {
  withEnv({ TRUSTED_PROXY: '1' }, () => {
    // Client spoofed 9.9.9.9; the one trusted proxy appended the real peer.
    assert.equal(getClientIp(req({ 'x-forwarded-for': '9.9.9.9, 1.2.3.4' })), '1.2.3.4')
    assert.equal(getClientIp(req({ 'x-forwarded-for': '1.2.3.4' })), '1.2.3.4')
    assert.equal(getClientIp(req({})), 'unknown')
  })
  withEnv({ TRUSTED_PROXY: '2' }, () => {
    assert.equal(getClientIp(req({ 'x-forwarded-for': '9.9.9.9, 1.2.3.4, 10.0.0.1' })), '1.2.3.4')
  })
})

test('#8 platform modes trust only the platform header', () => {
  withEnv({ TRUSTED_PROXY: 'vercel' }, () => {
    assert.equal(
      getClientIp(req({ 'x-vercel-forwarded-for': '1.2.3.4', 'x-forwarded-for': '9.9.9.9' })),
      '1.2.3.4',
    )
  })
  withEnv({ TRUSTED_PROXY: undefined, VERCEL: '1' }, () => {
    assert.equal(getClientIp(req({ 'x-vercel-forwarded-for': '1.2.3.4' })), '1.2.3.4')
  })
  withEnv({ TRUSTED_PROXY: 'cloudflare' }, () => {
    assert.equal(
      getClientIp(req({ 'cf-connecting-ip': '1.2.3.4', 'x-forwarded-for': '9.9.9.9' })),
      '1.2.3.4',
    )
    assert.equal(getClientIp(req({ 'x-forwarded-for': '9.9.9.9' })), 'unknown')
  })
})

test('#8 junk header values cannot mint buckets', () => {
  withEnv({ TRUSTED_PROXY: 'true' }, () => {
    assert.equal(getClientIp(req({ 'x-forwarded-for': 'not-an-ip; DROP' })), 'unknown')
    assert.equal(getClientIp(req({ 'x-forwarded-for': '1.2.3.4' })), '1.2.3.4')
    assert.equal(getClientIp(req({ 'x-forwarded-for': '2001:db8::1' })), '2001:db8::1')
  })
})

test('#8 webhook route uses the shared extractor', () => {
  const s = read('app/api/webhooks/email/route.ts')
  assert.match(s, /getClientIp\(request\)/)
  assert.doesNotMatch(s, /headers\.get\('x-forwarded-for'\)/)
})

// ── #5 login timing ─────────────────────────────────────────────────────────

test('#5 dummy compare is a real cost-12 bcrypt run', async () => {
  assert.match(read('lib/auth/password.ts'), /\$2a\$12\$/)
  await comparePasswordAgainstDummy('whatever') // resolves, result discarded
  assert.match(read('app/api/auth/login/route.ts'), /comparePasswordAgainstDummy\(password\)/)
})

test('#5 unknown email and wrong password answer identically', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  h.prisma.user.rows[0]!['passwordHash'] = await hashPassword('correct-horse-1')
  const login = h.load<typeof import('@/app/api/auth/login/route')>('app/api/auth/login/route.js')
  const post = (email: string, password: string) =>
    login.POST(
      new NextRequest('http://localhost/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password }),
      }),
    )
  const unknown = await post('nobody@example.com', 'correct-horse-1')
  const wrong = await post('olive@example.com', 'wrong-password-1')
  assert.equal(unknown.status, 401)
  assert.equal(wrong.status, 401)
  assert.deepEqual(await unknown.json(), await wrong.json())
})

// ── #9 rate limiter ─────────────────────────────────────────────────────────

test('#9 DB limiter allows up to the limit, then blocks with a block window', async () => {
  const h = createHarness()
  const rl = h.load<typeof import('@/lib/security/rate-limiter')>('lib/security/rate-limiter.js')
  for (let i = 0; i < 10; i++) {
    assert.equal((await rl.consumeRateLimit('auth', '1.2.3.4')).allowed, true, `attempt ${i + 1}`)
  }
  const blocked = await rl.consumeRateLimit('auth', '1.2.3.4')
  assert.equal(blocked.allowed, false)
  // Block duration (300s), not the 60s window, governs the wait.
  assert.ok(blocked.msBeforeNext > 60_000, `msBeforeNext=${blocked.msBeforeNext}`)
  // A different subject is unaffected.
  assert.equal((await rl.consumeRateLimit('auth', '5.6.7.8')).allowed, true)
})

test('#9 DB limiter fails closed on database error', async () => {
  const h = createHarness()
  h.prisma.$queryRaw = async () => {
    throw new Error('database unreachable')
  }
  const rl = h.load<typeof import('@/lib/security/rate-limiter')>('lib/security/rate-limiter.js')
  const res = await rl.consumeRateLimit('auth', '1.2.3.4')
  assert.equal(res.allowed, false)
  assert.ok(res.msBeforeNext > 0)
})

test('#9 expired window resets the bucket', async () => {
  const h = createHarness()
  const rl = h.load<typeof import('@/lib/security/rate-limiter')>('lib/security/rate-limiter.js')
  for (let i = 0; i < 11; i++) await rl.consumeRateLimit('auth', '1.2.3.4')
  assert.equal((await rl.consumeRateLimit('auth', '1.2.3.4')).allowed, false)
  const row = h.prisma.rateLimit.rows.find((r) => r['key'] === 'auth:1.2.3.4')!
  row['resetAt'] = new Date(Date.now() - 1000)
  assert.equal((await rl.consumeRateLimit('auth', '1.2.3.4')).allowed, true)
})

test('#9 per-email subject is normalized and hashed', async () => {
  const h = createHarness()
  const rl = h.load<typeof import('@/lib/security/rate-limiter')>('lib/security/rate-limiter.js')
  const a = rl.rateLimitEmailSubject('  Olive@Example.COM ')
  assert.equal(a, rl.rateLimitEmailSubject('olive@example.com'))
  assert.match(a, /^[0-9a-f]{64}$/)
  assert.doesNotMatch(a, /olive/)
})

test('#9 login per-email bucket trips across rotating IPs', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  h.prisma.user.rows[0]!['passwordHash'] = await hashPassword('correct-horse-1')
  const login = h.load<typeof import('@/app/api/auth/login/route')>('app/api/auth/login/route.js')
  const saved = process.env['TRUSTED_PROXY']
  process.env['TRUSTED_PROXY'] = 'true'
  try {
    let last: Response | undefined
    for (let i = 0; i < 11; i++) {
      last = await login.POST(
        new NextRequest('http://localhost/api/auth/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.0.0.${i}` },
          body: JSON.stringify({ email: 'olive@example.com', password: 'wrong-password-1' }),
        }),
      )
      if (i < 10) assert.equal(last.status, 401, `attempt ${i + 1}`)
    }
    assert.equal(last!.status, 429)
  } finally {
    if (saved === undefined) delete process.env['TRUSTED_PROXY']
    else process.env['TRUSTED_PROXY'] = saved
  }
})

test('#9 forgot-password per-email bucket trips across rotating IPs', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const forgot = h.load<typeof import('@/app/api/auth/forgot-password/route')>(
    'app/api/auth/forgot-password/route.js',
  )
  const saved = process.env['TRUSTED_PROXY']
  process.env['TRUSTED_PROXY'] = 'true'
  try {
    let last: Response | undefined
    for (let i = 0; i < 4; i++) {
      last = await forgot.POST(
        new NextRequest('http://localhost/api/auth/forgot-password', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.0.1.${i}` },
          body: JSON.stringify({ email: 'olive@example.com' }),
        }),
      )
      if (i < 3) assert.equal(last.status, 200, `attempt ${i + 1}`)
    }
    assert.equal(last!.status, 429)
  } finally {
    if (saved === undefined) delete process.env['TRUSTED_PROXY']
    else process.env['TRUSTED_PROXY'] = saved
  }
})

// ── #7 withAuth fresh context ───────────────────────────────────────────────

test('#7 ctx workspace/email come from the DB row, not stale JWT claims', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  // The account moved workspace and changed email after the token was minted.
  const row = h.prisma.user.rows[0]!
  row['workspaceId'] = 'ws-fresh'
  row['email'] = 'fresh@example.com'
  const jwt = h.load<typeof import('@/lib/auth/jwt')>('lib/auth/jwt.js')
  const stale = jwt.generateAccessToken({
    userId: 'owner1',
    workspaceId: 'ws-stale',
    email: 'stale@example.com',
    sv: 0,
  })
  const { withAuth } = h.load<typeof import('@/lib/auth/withAuth')>('lib/auth/withAuth.js')
  let seen: { workspaceId: string; email: string; userId: string } | undefined
  const handler = withAuth(async (_request, ctx) => {
    seen = ctx
    return new Response('ok') as never
  })
  const res = await handler(
    new NextRequest('http://localhost/api/x', { headers: { cookie: `access_token=${stale}` } }),
  )
  assert.equal(res.status, 200)
  assert.equal(seen!.workspaceId, 'ws-fresh')
  assert.equal(seen!.email, 'fresh@example.com')
  assert.equal(seen!.userId, 'owner1')
  assert.doesNotMatch(read('lib/auth/withAuth.ts'), /workspaceId: payload\.workspaceId/)
})

// ── #6 + #10 refresh: cookie-only, family rotation, reuse detection ────────

async function seedRefresh(h: ReturnType<typeof createHarness>) {
  await seedBasics(h.prisma)
  const jwt = h.load<typeof import('@/lib/auth/jwt')>('lib/auth/jwt.js')
  const raw = jwt.generateRefreshToken({ userId: 'owner1', sv: 0 })
  await h.prisma.refreshToken.create({
    data: {
      token: hashAuthToken(raw),
      userId: 'owner1',
      expiresAt: new Date(Date.now() + 7 * 24 * 3600 * 1000),
      familyId: 'fam1',
      generation: 0,
      revokedAt: null,
    },
  })
  const refresh = h.load<typeof import('@/app/api/auth/refresh/route')>('app/api/auth/refresh/route.js')
  const post = (token: string) =>
    refresh.POST(
      new NextRequest('http://localhost/api/auth/refresh', {
        method: 'POST',
        headers: { cookie: `refresh_token=${token}` },
      }),
    )
  return { raw, post, refresh }
}

test('#6 refresh is cookie-only; #10 rotation tombstones and continues the family', async () => {
  const h = createHarness()
  const { raw, post } = await seedRefresh(h)
  const res = await post(raw)
  assert.equal(res.status, 200)
  const body = (await res.json()) as Record<string, unknown>
  assert.equal(body['accessToken'], undefined)
  assert.match(res.headers.get('set-cookie') ?? '', /access_token=/)
  assert.match(res.headers.get('set-cookie') ?? '', /refresh_token=/)

  const rows = h.prisma.refreshToken.rows
  assert.equal(rows.length, 2)
  const tombstone = rows.find((r) => r['token'] === hashAuthToken(raw))!
  assert.ok(tombstone['revokedAt'] instanceof Date)
  const next = rows.find((r) => r['token'] !== hashAuthToken(raw))!
  assert.equal(next['familyId'], 'fam1')
  assert.equal(next['generation'], 1)
  assert.equal(next['revokedAt'], null)
})

test('#10 replay inside the grace window is a race (409), family untouched', async () => {
  const h = createHarness()
  const { raw, post } = await seedRefresh(h)
  assert.equal((await post(raw)).status, 200)
  const replay = await post(raw)
  assert.equal(replay.status, 409)
  assert.equal(h.prisma.refreshToken.rows.length, 2)
  assert.equal(h.prisma.user.rows[0]!['sessionVersion'], 0)
})

test('#10 replay after the grace window revokes the family and bumps session version', async () => {
  const h = createHarness()
  const { raw, post, refresh } = await seedRefresh(h)
  assert.equal((await post(raw)).status, 200)
  const tombstone = h.prisma.refreshToken.rows.find((r) => r['token'] === hashAuthToken(raw))!
  tombstone['revokedAt'] = new Date(Date.now() - refresh.REFRESH_REUSE_GRACE_MS - 1000)
  const replay = await post(raw)
  assert.equal(replay.status, 401)
  // Whole family gone (tombstone and the live successor), generation bumped
  // so outstanding access tokens die too, cookies cleared.
  assert.equal(h.prisma.refreshToken.rows.length, 0)
  assert.equal(h.prisma.user.rows[0]!['sessionVersion'], 1)
  assert.match(replay.headers.get('set-cookie') ?? '', /access_token=;/)
})

test('#6 client refresh handling no longer reads a token from the body', () => {
  for (const p of ['lib/client/api.ts', 'lib/client/auth.ts']) {
    assert.doesNotMatch(read(p), /json\.accessToken|refreshJson\.accessToken/, p)
  }
  assert.doesNotMatch(read('app/api/auth/refresh/route.ts'), /NextResponse\.json\(\{ accessToken \}\)/)
})

test('#10 schema and migration carry the family columns', () => {
  const schema = read('prisma/schema.prisma')
  assert.match(schema, /familyId\s+String\?/)
  assert.match(schema, /generation Int\s+@default\(0\)/)
  assert.match(schema, /revokedAt DateTime\?/)
  const migration = read(
    'prisma/migrations/20261216233000_refresh_token_family_reuse_detection/migration.sql',
  )
  assert.match(migration, /ADD COLUMN "familyId" TEXT/)
  assert.match(migration, /ADD COLUMN "generation" INTEGER NOT NULL DEFAULT 0/)
  assert.match(migration, /ADD COLUMN "revokedAt" TIMESTAMP\(3\)/)
  assert.match(migration, /CREATE INDEX "RefreshToken_familyId_idx"/)
})

test('#10 every sign-in path starts a family', () => {
  for (const p of ['lib/auth/session.ts', 'lib/db/registration.ts', 'lib/db/invites.ts']) {
    assert.match(read(p), /familyId: crypto\.randomUUID\(\)/, p)
  }
})

test('#10 same-second refresh mints are distinct tokens (jti)', () => {
  const h = createHarness()
  const jwt = h.load<typeof import('@/lib/auth/jwt')>('lib/auth/jwt.js')
  const a = jwt.generateRefreshToken({ userId: 'owner1', sv: 0 })
  const b = jwt.generateRefreshToken({ userId: 'owner1', sv: 0 })
  assert.notEqual(a, b)
  assert.ok(jwt.verifyRefreshToken(a))
  assert.ok(jwt.verifyRefreshToken(b))
})
