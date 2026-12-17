/**
 * Who the edge lets through, and where it sends everyone else.
 *
 * Two faults this pins down, both of which showed the wrong page to someone who
 * was in fact signed in:
 *
 *   - `/register` was not in the matcher at all, so a signed-in visitor was
 *     served the registration form.
 *   - `/login` redirected only while the *access* token was still valid. That
 *     token lives fifteen minutes against a seven-day session, so for almost
 *     the whole life of a session, returning to /login showed the login form to
 *     someone who never needed to sign in again.
 *
 * The redirect must happen at the edge — a client-side one renders the form
 * first, and the person sees it flash before being moved.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { SignJWT } from 'jose'
import { NextRequest } from 'next/server'

const env = process.env as Record<string, string | undefined>
env.JWT_ACCESS_SECRET ??= 'test-only-access-secret-not-a-real-key'
env.JWT_REFRESH_SECRET ??= 'test-only-refresh-secret-not-a-real-key'
env.NODE_ENV ??= 'test'

// Required rather than imported: the module throws at load time unless the JWT
// secrets above are already set, which a top-level import would not guarantee.
const { middleware, config } = require('@/middleware') as typeof import('@/middleware')

const key = (name: 'JWT_ACCESS_SECRET' | 'JWT_REFRESH_SECRET') => new TextEncoder().encode(env[name]!)

async function token(kind: 'access' | 'refresh', { expired = false } = {}): Promise<string> {
  const secret = key(kind === 'access' ? 'JWT_ACCESS_SECRET' : 'JWT_REFRESH_SECRET')
  return new SignJWT({ userId: 'u1', sv: 1 })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt(expired ? Math.floor(Date.now() / 1000) - 7200 : undefined)
    .setExpirationTime(expired ? Math.floor(Date.now() / 1000) - 3600 : '15m')
    .sign(secret)
}

function request(path: string, cookies: Record<string, string> = {}): NextRequest {
  const req = new NextRequest(`https://app.invalid${path}`)
  for (const [name, value] of Object.entries(cookies)) req.cookies.set(name, value)
  return req
}

/** Where the edge sends this request, or null when it serves the page. */
async function destination(path: string, cookies: Record<string, string> = {}): Promise<string | null> {
  const res = await middleware(request(path, cookies))
  const location = res.headers.get('location')
  return location ? new URL(location).pathname : null
}

const PROTECTED = ['/dashboard', '/leads', '/outreach', '/resources', '/emails', '/settings', '/replies', '/batches', '/admin']

test('the matcher covers the entry pages and every signed-in area', () => {
  for (const path of ['/', '/login', '/register', ...PROTECTED]) {
    const covered = config.matcher.some((m) => m === path || m === `${path}/:path*`)
    assert.ok(covered, `${path} is not matched, so the edge never sees it`)
  }
})

// ── signed out ──────────────────────────────────────────────────────────────

test('a signed-out visitor is sent to /login from every protected page', async () => {
  for (const path of PROTECTED) {
    assert.equal(await destination(path), '/login', `${path} must not render for a signed-out visitor`)
  }
})

test('a signed-out visitor is served /login and /register normally', async () => {
  assert.equal(await destination('/login'), null)
  assert.equal(await destination('/register'), null)
})

test('the landing page is public either way', async () => {
  assert.equal(await destination('/'), null)
  assert.equal(await destination('/', { access_token: await token('access') }), null)
})

// ── signed in ───────────────────────────────────────────────────────────────

test('a signed-in visitor never sees the login or registration form', async () => {
  const cookies = { access_token: await token('access'), refresh_token: await token('refresh') }
  assert.equal(await destination('/login', cookies), '/dashboard')
  assert.equal(await destination('/register', cookies), '/dashboard')
})

test('an expired access token still counts as signed in while the session is renewable', async () => {
  // The common case: the access token lives 15 minutes, the session 7 days.
  const cookies = { access_token: await token('access', { expired: true }), refresh_token: await token('refresh') }
  assert.equal(await destination('/login', cookies), '/dashboard', 'showing the form here asks for a password nobody needs to type')
  assert.equal(await destination('/register', cookies), '/dashboard')
  assert.equal(await destination('/dashboard', cookies), null, 'the app renders and refreshes its own token')
})

test('a renewable session with no access token at all is still signed in', async () => {
  const cookies = { refresh_token: await token('refresh') }
  assert.equal(await destination('/login', cookies), '/dashboard')
  assert.equal(await destination('/dashboard', cookies), null)
})

// ── expired and forged credentials ──────────────────────────────────────────

test('when both tokens are expired the visitor is sent to login and the pair is cleared', async () => {
  const cookies = {
    access_token: await token('access', { expired: true }),
    refresh_token: await token('refresh', { expired: true }),
  }
  const res = await middleware(request('/dashboard', cookies))
  assert.equal(new URL(res.headers.get('location')!).pathname, '/login')
  const cleared = res.cookies.getAll().filter((c) => c.name.endsWith('_token'))
  assert.equal(cleared.length, 2, 'both cookies must be cleared')
  for (const cookie of cleared) assert.equal(cookie.value, '', `${cookie.name} was not cleared`)
})

test('a token signed with the wrong secret is not a session', async () => {
  const forged = await new SignJWT({ userId: 'u1', sv: 1 })
    .setProtectedHeader({ alg: 'HS256' })
    .setExpirationTime('15m')
    .sign(new TextEncoder().encode('not-the-real-secret'))

  assert.equal(await destination('/dashboard', { access_token: forged, refresh_token: forged }), '/login')
  assert.equal(await destination('/login', { access_token: forged }), null, 'and the login form is served')
})

// ── the client's own re-check ───────────────────────────────────────────────

test('the auth provider re-reads the identity when the tab is looked at again', () => {
  const source = fs.readFileSync(path.join(process.cwd(), 'lib', 'context', 'auth-context.tsx'), 'utf8')
  assert.match(source, /visibilitychange/, 'a tab left open kept showing a stale role')
  assert.match(source, /removeEventListener\('visibilitychange'/, 'the listener must be removed on unmount')
  assert.match(source, /authVersion\.current !== version/, 'a concurrent login or logout must win over a late re-check')
})

// ── the /dashboard <-> /login loop (2026-12-17) ─────────────────────────────
//
// A signature-valid cookie whose session the database had already ended
// (sessions purged by migration) made the two layers disagree forever:
// API routes answered 401, the client sent the person to /login, and the
// edge — which can only check signatures — bounced them back to
// /dashboard. The same loop started whenever the database would not
// answer at all, because that failure was also reported as 401.

test('?session=expired serves the login form even with signature-valid cookies', async () => {
  const cookies = { access_token: await token('access'), refresh_token: await token('refresh') }
  assert.equal(await destination('/login?session=expired', cookies), null,
    'the client has established the session is dead; bouncing back restarts the loop')
  assert.equal(await destination('/register?session=expired', cookies), null)
  // Without the flag the signed-in redirect still applies.
  assert.equal(await destination('/login', cookies), '/dashboard')
})

test('every client redirect to /login on session failure carries the flag', () => {
  const sites = [
    'lib/client/api.ts',
    'app/dashboard/layout.tsx',
    'components/layout/DashboardLayout.tsx',
    'components/layout/UserMenu.tsx',
  ]
  for (const site of sites) {
    const source = fs.readFileSync(path.join(process.cwd(), site), 'utf8')
    assert.match(source, /\/login\?session=expired/, `${site} must not redirect to a bare /login`)
    assert.doesNotMatch(source, /replace\('\/login'\)|href = '\/login'/,
      `${site} still has a bare /login redirect the edge can bounce`)
  }
})

test('withAuth answers 503 and preserves cookies when the database is switched off', async (t) => {
  // The Phase 0 guard throws before any connection is attempted, which is
  // exactly the 2026-12-17 state: DATABASE_OPERATIONS_ENABLED not 'true'.
  const previous = env.DATABASE_OPERATIONS_ENABLED
  env.DATABASE_OPERATIONS_ENABLED = 'false'
  try {
    const { generateAccessToken } = require('@/lib/auth/jwt') as typeof import('@/lib/auth/jwt')
    let withAuth: typeof import('@/lib/auth/withAuth').withAuth
    try {
      withAuth = (require('@/lib/auth/withAuth') as typeof import('@/lib/auth/withAuth')).withAuth
    } catch (error) {
      // Sandbox without a generated Prisma client: importing the db client
      // throws before withAuth can run. The source assertions below still
      // pin the behaviour; this live check runs wherever the client exists.
      if (error instanceof Error && /no generated client/.test(error.message)) {
        t.skip('no generated Prisma client in this environment')
        return
      }
      throw error
    }
    const access = generateAccessToken({ userId: 'u1', workspaceId: 'w1', email: 'a@b.invalid', sv: 1 })
    const req = request('/api/auth/me', { access_token: access, refresh_token: 'still-valid' })
    const res = await withAuth(async () => {
      throw new Error('handler must not run when the database cannot answer')
    })(req)
    assert.equal(res.status, 503, 'database unavailability is not a signed-out user')
    const cleared = res.cookies.getAll().filter((c) => c.name.endsWith('_token') && c.value === '')
    assert.equal(cleared.length, 0, 'cookies must survive a transient failure')
  } finally {
    if (previous === undefined) delete env.DATABASE_OPERATIONS_ENABLED
    else env.DATABASE_OPERATIONS_ENABLED = previous
  }
})

test('withAuth clears both cookies only for a session proven dead', () => {
  const source = fs.readFileSync(path.join(process.cwd(), 'lib', 'auth', 'withAuth.ts'), 'utf8')
  assert.match(source, /isDatabaseUnavailable\(error\)/, 'DB failure must be told apart from a dead session')
  assert.match(source, /status: 503/, 'DB failure must answer 503, not 401')
  assert.doesNotMatch(source, /\.catch\(\(\) => null\)/,
    'collapsing a DB error into "no account" is what started the loop')
  const clears = source.match(/clearAuthCookies\(NextResponse\.json\(\{ error: 'Unauthorized' \}/g) ?? []
  assert.equal(clears.length, 2, 'account-gone and stale-generation must both clear the pair')
  assert.match(source, /response\.cookies\.set\('access_token', '', base\)/)
  assert.match(source, /response\.cookies\.set\('refresh_token', '', base\)/,
    'leaving the refresh cookie behind lets the edge keep bouncing /login')
})

test('the client treats a 5xx identity check as an error, not a sign-out', () => {
  const auth = fs.readFileSync(path.join(process.cwd(), 'lib', 'client', 'auth.ts'), 'utf8')
  assert.match(auth, /refreshed\.status >= 500/, 'a 503 refresh is not an expired session')
  assert.match(auth, /res\.status >= 500/, 'a 503 /me is not a signed-out user')
  const api = fs.readFileSync(path.join(process.cwd(), 'lib', 'client', 'api.ts'), 'utf8')
  assert.match(api, /'unavailable'/, 'apiRequest must not redirect to /login on a server failure')
  const layout = fs.readFileSync(path.join(process.cwd(), 'app', 'dashboard', 'layout.tsx'), 'utf8')
  assert.match(layout, /!user && error/, 'the dashboard shows a retry instead of redirecting on error')
  assert.match(layout, /onClick=\{retry\}/)
})
