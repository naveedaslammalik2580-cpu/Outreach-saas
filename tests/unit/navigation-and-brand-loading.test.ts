/**
 * Getting around the app, and how fast a refresh gets there.
 *
 *   - A signed-in user can open the landing page. Middleware used to redirect
 *     `/` to `/dashboard` for anyone with a session, so a Home link inside the
 *     app would only have bounced back.
 *   - `/login` still forwards a signed-in user to the dashboard.
 *   - Public pages are not held behind "Loading brands…"; everything else is.
 *   - `GET /api/brands?view=summary`, the call every refresh makes, skips the
 *     per-brand record counts and keeps exactly the same access rules.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { SignJWT } from 'jose'
import { Role } from '@prisma/client'

import { createHarness, type Harness } from './helpers/service-harness'
import { isPublicPath } from '@/lib/auth/publicPaths'

/** Repository root (tests run from .test-build/tests/unit). */
const ROOT = path.resolve(__dirname, '..', '..', '..')

// ── middleware ──────────────────────────────────────────────────────────────

const ACCESS = 'test-only-access-secret-not-a-real-key'
process.env['JWT_ACCESS_SECRET'] ??= ACCESS
process.env['JWT_REFRESH_SECRET'] ??= 'test-only-refresh-secret-not-a-real-key'

async function signedInRequest(url: string): Promise<NextRequest> {
  const token = await new SignJWT({ userId: 'u1' })
    .setProtectedHeader({ alg: 'HS256' })
    .setExpirationTime('10m')
    .sign(new TextEncoder().encode(process.env['JWT_ACCESS_SECRET']!))
  return new NextRequest(url, { headers: { cookie: `access_token=${token}` } })
}

const loadMiddleware = () =>
  require(path.resolve(__dirname, '..', '..', 'middleware.js')) as typeof import('../../middleware')

test('a signed-in user can open the landing page', async () => {
  const { middleware } = loadMiddleware()
  const res = await middleware(await signedInRequest('http://localhost/'))
  assert.equal(res.headers.get('location'), null, 'the landing page redirected a signed-in user')
})

test('a signed-in user visiting /login is still sent to the dashboard', async () => {
  const { middleware } = loadMiddleware()
  const res = await middleware(await signedInRequest('http://localhost/login'))
  assert.equal(new URL(res.headers.get('location')!).pathname, '/dashboard')
})

test('a dashboard route without any session still goes to /login', async () => {
  const { middleware } = loadMiddleware()
  const res = await middleware(new NextRequest('http://localhost/leads'))
  assert.equal(new URL(res.headers.get('location')!).pathname, '/login')
})

// ── which pages wait for brands ─────────────────────────────────────────────

test('public pages render without waiting for brands', () => {
  for (const p of ['/', '/login', '/register', '/terms', '/privacy', '/reset-password/abc', '/verify-email']) {
    assert.equal(isPublicPath(p), true, `${p} should not wait for brands`)
  }
})

test('dashboard pages wait for brands, including ones that merely start like a public path', () => {
  for (const p of ['/dashboard', '/leads', '/leads/123', '/admin/unmatched-replies', '/settings', '/loginx', '/termsheet', null]) {
    assert.equal(isPublicPath(p), false, `${String(p)} must wait for a brand before mounting`)
  }
})

test('the root layout supplies the navigation shell shown while brands load', () => {
  const layout = fs.readFileSync(path.join(ROOT, 'app', 'layout.tsx'), 'utf8')
  assert.match(layout, /<BrandProvider pendingShell=\{<PendingDashboardShell \/>\}>/)
})

// ── sidebar ─────────────────────────────────────────────────────────────────

test('the sidebar wordmark links home and admin screens are grouped', () => {
  const source = fs.readFileSync(path.join(ROOT, 'components', 'layout', 'Sidebar.tsx'), 'utf8')
  assert.match(source, /href="\/"/, 'no link to the landing page')
  assert.match(source, /isAdmin && \(/, 'the admin section must be gated on the admin role')
  assert.match(source, />\s*Admin\s*</, 'no visible Admin heading')
  // Sign-out moved to the avatar menu; see tests/unit/user-menu-and-activity.test.ts.
  const menu = fs.readFileSync(path.join(ROOT, 'components', 'layout', 'UserMenu.tsx'), 'utf8')
  assert.match(menu, /await logout\(\)[\s\S]{0,240}router\.replace\('\/login\?session=expired'\)/, 'sign out must land on /login')
})

// ── GET /api/brands?view=summary ────────────────────────────────────────────

type BrandsRoute = typeof import('../../app/api/brands/route')
let actorId = 'admin1'

async function setup(): Promise<Harness> {
  const h = createHarness()
  const authPath = path.resolve(__dirname, '../../lib/auth/withAuth.js')
  require.cache[authPath] = {
    id: authPath, filename: authPath, loaded: true,
    exports: {
      withAuth: (handler: (req: NextRequest, ctx: { userId: string; workspaceId: string }) => Promise<Response>) =>
        (req: NextRequest) => handler(req, { userId: actorId, workspaceId: 'forged' }),
    },
  } as NodeJS.Module

  await h.prisma.workspace.create({ data: { id: 'ws1', name: 'W', timezone: 'UTC', emailProvider: 'auto' } })
  await h.prisma.workspace.create({ data: { id: 'ws2', name: 'Other', timezone: 'UTC', emailProvider: 'auto' } })
  await h.prisma.user.create({ data: { id: 'admin1', name: 'A', email: 'a@example.invalid', role: Role.ADMIN, workspaceId: 'ws1' } })
  await h.prisma.user.create({ data: { id: 'member1', name: 'M', email: 'm@example.invalid', role: Role.USER, workspaceId: 'ws1' } })
  for (const [id, ws, name] of [['b1', 'ws1', 'Alpha'], ['b2', 'ws1', 'Beta'], ['bx', 'ws2', 'Foreign']] as const) {
    await h.prisma.brand.create({ data: { id, workspaceId: ws, name, slug: id, status: 'ACTIVE', logoUrl: null, websiteUrl: `https://${id}.invalid` } })
  }
  await h.prisma.brandMembership.create({ data: { workspaceId: 'ws1', userId: 'member1', brandId: 'b2' } })
  return h
}

const getBrands = async (h: Harness, who: string, query: string) => {
  actorId = who
  const route = h.load<BrandsRoute>('app/api/brands/route.js')
  const res = await route.GET(new NextRequest(`http://localhost/api/brands${query}`))
  const body = await res.json()
  return { status: res.status, items: body.data as Array<Record<string, unknown>> }
}

test('the summary view gives an admin every workspace brand without record counts', async () => {
  const h = await setup()
  const { status, items } = await getBrands(h, 'admin1', '?view=summary')
  assert.equal(status, 200)
  assert.deepEqual(items.map((b) => b['id']).sort(), ['b1', 'b2'], 'another workspace’s brand leaked')
  for (const b of items) {
    assert.equal(b['counts'], undefined, 'the summary view must not compute counts')
    assert.ok('websiteUrl' in b && 'logoUrl' in b, 'the brands page edit form needs logo and website')
  }
})

test('the summary view gives a member only their assigned brands', async () => {
  const h = await setup()
  const { items } = await getBrands(h, 'member1', '?view=summary')
  assert.deepEqual(items.map((b) => b['id']), ['b2'])
})

test('the app loads brands through the summary view', () => {
  const source = fs.readFileSync(path.join(ROOT, 'lib', 'context', 'brand-context.tsx'), 'utf8')
  assert.match(source, /'\/api\/brands\?view=summary'/)
})

test('a dashboard page does not mount while the session is still being resolved', () => {
  // Observed in the browser: with no user yet, /leads mounted and requested
  // `/api/leads?page=1` with no brand before `/api/auth/me` had answered.
  const source = fs.readFileSync(path.join(ROOT, 'lib', 'context', 'brand-context.tsx'), 'utf8')
  assert.match(source, /const waiting = !isPublicPath\(pathname\) && \(authLoading \|\| \(Boolean\(user\) && !ready\)\)/)
})
