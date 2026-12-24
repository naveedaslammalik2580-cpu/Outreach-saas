/**
 * Fixes from the page and API performance audit.
 *
 *   - Functions run in Mumbai, next to the database (`vercel.json`).
 *   - `/api/batches` shares identical per-owner/sender/brand lookups across the
 *     page instead of repeating them for every batch (34 queries for 3 batches).
 *   - `/api/workspace/members` reads brand assignments in one query, not one per
 *     member.
 *   - Signed-in screens that middleware did not cover now redirect at the edge.
 *   - The admin dashboard fetches and polls `/api/metrics` once, not twice.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { NextRequest } from 'next/server'

import { createHarness } from './helpers/service-harness'

const ROOT = path.resolve(__dirname, '..', '..', '..')

test('Vercel functions are pinned to Mumbai, next to the Supabase database', () => {
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8')) as { regions?: string[] }
  assert.deepEqual(config.regions, ['bom1'])
})

// ── batch serialization ─────────────────────────────────────────────────────

test('a serialize context computes each key once, however many batches ask', async () => {
  createHarness()
  const { createSerializeContext } = require(path.resolve(__dirname, '../../lib/server/batchSerializer.js')) as typeof import('@/lib/server/batchSerializer')
  const ctx = createSerializeContext()
  let calls = 0
  const compute = async () => { calls++; return 'Asia/Karachi' }
  const results = await Promise.all([ctx.memo('tz:ws1', compute), ctx.memo('tz:ws1', compute), ctx.memo('tz:ws1', compute)])
  assert.deepEqual(results, ['Asia/Karachi', 'Asia/Karachi', 'Asia/Karachi'])
  assert.equal(calls, 1, 'concurrent callers must share one in-flight computation')
  await ctx.memo('tz:ws2', compute)
  assert.equal(calls, 2, 'a different key computes separately')
})

test('separate requests never share a context', async () => {
  createHarness()
  const { createSerializeContext } = require(path.resolve(__dirname, '../../lib/server/batchSerializer.js')) as typeof import('@/lib/server/batchSerializer')
  let calls = 0
  const compute = async () => ++calls
  assert.equal(await createSerializeContext().memo('k', compute), 1)
  assert.equal(await createSerializeContext().memo('k', compute), 2, 'a fresh request must not see a stale answer')
})

test('the batches list serializes every row through one shared context', () => {
  // Normalize CRLF/CR to LF so the multi-line regex below is Windows-safe.
  const route = fs.readFileSync(path.join(ROOT, 'app', 'api', 'batches', 'route.ts'), 'utf8').replace(/\r\n?/g, '\n')
  assert.match(route, /const ctx = createSerializeContext\(\)\s*\n\s*const items = await Promise\.all\(rows\.map\(\(row\) => serializeBatch\(row, ctx, \{ approvalCheck: false \}\)\)\)/)
  // Every single-batch route keeps the full approval check.
  const dir = path.join(ROOT, 'app', 'api', 'batches', '[id]')
  for (const file of fs.readdirSync(dir, { recursive: true }) as string[]) {
    if (!file.endsWith('route.ts')) continue
    const source = fs.readFileSync(path.join(dir, file), 'utf8')
    assert.ok(!source.includes('approvalCheck'), `${file} must not skip the approval check`)
  }
})

// ── member brand assignments ────────────────────────────────────────────────

test('member brand assignments come back per user from one query', async () => {
  const h = createHarness()
  for (const [id, ws, user, brand] of [
    ['m1', 'ws1', 'u1', 'b1'], ['m2', 'ws1', 'u1', 'b2'], ['m3', 'ws1', 'u2', 'b1'], ['m4', 'ws2', 'u1', 'bx'],
  ]) await h.prisma.brandMembership.create({ data: { id, workspaceId: ws, userId: user, brandId: brand } })

  const brands = h.load<typeof import('@/lib/db/brands')>('lib/db/brands.js')
  const before = h.prisma.brandMembership.rows.length
  const byUser = await brands.memberBrandIdsByUser('ws1', ['u1', 'u2', 'u3'])

  assert.deepEqual(Object.fromEntries(byUser), { u1: ['b1', 'b2'], u2: ['b1'], u3: [] })
  assert.equal(h.prisma.brandMembership.rows.length, before)
  // Same answers as the per-member function it replaces.
  for (const u of ['u1', 'u2', 'u3']) {
    assert.deepEqual(byUser.get(u), await brands.memberBrandIds('ws1', u))
  }
})

// ── middleware coverage ─────────────────────────────────────────────────────

process.env['JWT_ACCESS_SECRET'] ??= 'test-only-access-secret-not-a-real-key'
process.env['JWT_REFRESH_SECRET'] ??= 'test-only-refresh-secret-not-a-real-key'

for (const route of ['/batches', '/batches/abc', '/emails', '/notifications', '/team-performance', '/brands']) {
  test(`a signed-out visitor to ${route} is redirected to /login by middleware`, async () => {
    const { middleware, config } = require(path.resolve(__dirname, '..', '..', 'middleware.js')) as typeof import('../../middleware')
    const base = '/' + route.split('/')[1]
    assert.ok(config.matcher.includes(`${base}/:path*`), `${base} is not covered by the middleware matcher`)
    const res = await middleware(new NextRequest(`http://localhost${route}`))
    assert.equal(new URL(res.headers.get('location')!).pathname, '/login')
  })
}

test('every signed-in page directory is covered by middleware', () => {
  const { config } = require(path.resolve(__dirname, '..', '..', 'middleware.js')) as typeof import('../../middleware')
  const publicDirs = new Set(['api', 'login', 'register', 'forgot-password', 'reset-password', 'verify-email', 'accept-invite', 'terms', 'privacy', 'unsubscribed', 'about', 'contact', 'pricing', 'refund', 'resources'])
  const uncovered = fs.readdirSync(path.join(ROOT, 'app'), { withFileTypes: true })
    .filter((d) => d.isDirectory() && !publicDirs.has(d.name))
    .map((d) => d.name)
    .filter((name) => !config.matcher.includes(`/${name}/:path*`))
  assert.deepEqual(uncovered, [], 'a signed-in page is not protected at the edge')
})

// ── dashboard ───────────────────────────────────────────────────────────────

test('the dashboard requests metrics through a single SWR hook', () => {
  const source = fs.readFileSync(path.join(ROOT, 'app', 'dashboard', 'page.tsx'), 'utf8')
  const metricsHooks = source.match(/useSWR\(\s*[^\n]*metrics/gi) ?? []
  assert.equal(metricsHooks.length, 1, `expected one metrics hook, found ${metricsHooks.length}`)
  assert.ok(!/'admin-metrics'/.test(source), 'the separate admin-metrics request is back')
})
