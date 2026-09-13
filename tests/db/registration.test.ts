/**
 * Workspace registration against the real database.
 *
 * This is the path that failed live with `500 {"error":"Failed to create
 * workspace"}`. The cause was not the database: `createWorkspace` wrapped every
 * error in `catch { return null }`, so the Phase 0 capability guard refusing all
 * queries was reported as a workspace-creation failure. These tests pin both
 * halves of the fix — the outcome is now typed and accurate, and the records are
 * created in one transaction or not at all.
 *
 * Every record is namespaced with this run's id and removed in `after`, so the
 * seeded fixture is untouched. No provider is contacted: the service sends no
 * email, and the route's delivery step is covered in the unit suite.
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import type { PrismaClient } from '@prisma/client'

import { registerWorkspaceOwner, toSlug } from '@/lib/db/registration'
import { runAsApplication } from '@/lib/db/context'

import { connect, disconnect, id, RUN_ID } from './helpers'

let owner: PrismaClient

/** Ids this suite created, cleaned child-first in `after`. */
const created: { users: string[]; workspaces: string[] } = { users: [], workspaces: [] }

before(() => {
  owner = connect('MIGRATION_DATABASE_URL')
})

after(async () => {
  // Child-first, and scoped to this run only. RefreshToken, BrandMembership and
  // Brand all cascade from their parents, but they are removed explicitly so a
  // changed referential action cannot silently leave rows behind.
  for (const userId of created.users) {
    await owner.refreshToken.deleteMany({ where: { userId } }).catch(() => {})
  }
  for (const workspaceId of created.workspaces) {
    await owner.brandMembership.deleteMany({ where: { workspaceId } }).catch(() => {})
    await owner.brand.deleteMany({ where: { workspaceId } }).catch(() => {})
    await owner.user.deleteMany({ where: { workspaceId } }).catch(() => {})
    await owner.workspace.deleteMany({ where: { id: workspaceId } }).catch(() => {})
  }
  // Belt and braces: anything still carrying this run's prefix.
  await owner.workspace.deleteMany({ where: { slug: { startsWith: RUN_ID.toLowerCase() } } }).catch(() => {})
  await disconnect(owner)
})

/** Valid input, namespaced so it cannot collide with the fixture or another run. */
function input(label: string, overrides: Record<string, unknown> = {}) {
  const unique = `${RUN_ID}-${label}`.toLowerCase()
  return {
    userId: crypto.randomUUID(),
    name: `Probe ${label}`,
    email: `${unique}@example.invalid`,
    passwordHash: '$2a$10$probeOnlyHashNotUsableForLoginXXXXXXXXXXXXXXXXXXXXXXXXXXX',
    workspaceName: `Probe WS ${unique}`,
    verifyToken: crypto.randomBytes(16).toString('hex'),
    verifyTokenExpiry: new Date(Date.now() + 86_400_000),
    refreshToken: `probe-refresh-${unique}`,
    refreshTokenExpiry: new Date(Date.now() + 3_600_000),
    ...overrides,
  }
}

const register = (args: ReturnType<typeof input>) =>
  runAsApplication('test:registration', () => registerWorkspaceOwner(args))

test('a registration creates workspace, ADMIN, brand, membership and session together', async () => {
  const args = input('happy')
  const result = await register(args)

  assert.equal(result.ok, true, `registration failed: ${result.ok ? '' : result.reason}`)
  if (!result.ok) return
  created.users.push(result.owner.userId)
  created.workspaces.push(result.owner.workspaceId)

  const { owner: o } = result
  assert.equal(o.userId, args.userId, 'the user id the caller signed tokens against was not used')
  assert.equal(o.role, 'ADMIN')
  assert.equal(o.sessionVersion, 0, 'a new credential must be stamped with generation 0')

  // Every required record exists, and is wired to the right parents.
  const user = await owner.user.findUniqueOrThrow({
    where: { id: o.userId },
    select: { email: true, role: true, workspaceId: true, sessionVersion: true, emailVerified: true, verifyToken: true },
  })
  assert.equal(user.email, args.email.toLowerCase())
  assert.equal(user.role, 'ADMIN')
  assert.equal(user.workspaceId, o.workspaceId)
  assert.equal(user.sessionVersion, 0)
  assert.equal(user.emailVerified, false, 'a new account must not start verified')
  assert.equal(user.verifyToken, args.verifyToken, 'the verification token was not stored')

  const brand = await owner.brand.findUniqueOrThrow({
    where: { id: o.brandId },
    select: { workspaceId: true, status: true, slug: true },
  })
  assert.equal(brand.workspaceId, o.workspaceId, 'the brand belongs to another workspace')
  assert.equal(brand.status, 'ACTIVE', 'the first brand must be active or no work can start')
  assert.match(brand.slug, /^[a-z0-9]+(-[a-z0-9]+)*$/, 'brand slug violates Brand_slug_normalized')

  const membership = await owner.brandMembership.findFirstOrThrow({
    where: { userId: o.userId, brandId: o.brandId },
    select: { workspaceId: true },
  })
  assert.equal(membership.workspaceId, o.workspaceId)

  const token = await owner.refreshToken.findFirstOrThrow({
    where: { token: args.refreshToken },
    select: { userId: true, expiresAt: true },
  })
  assert.equal(token.userId, o.userId, 'the session was attached to the wrong user')
  assert.ok(token.expiresAt > new Date(), 'the new session is already expired')
})

test('the new owner can actually see their brand', async () => {
  // The reason the brand is created at all: without one, every scoped list reads
  // empty. Assert the membership-and-brand pair a selector would resolve.
  const args = input('visible')
  const result = await register(args)
  assert.equal(result.ok, true)
  if (!result.ok) return
  created.users.push(result.owner.userId)
  created.workspaces.push(result.owner.workspaceId)

  const brands = await owner.brand.findMany({
    where: { workspaceId: result.owner.workspaceId, status: 'ACTIVE' },
    select: { id: true },
  })
  assert.equal(brands.length, 1, 'a new workspace must start with exactly one active brand')
  assert.equal(brands[0]!.id, result.owner.brandId)
})

test('a second workspace cannot reuse a slug, and says so', async () => {
  const first = input('dupslug')
  const ok = await register(first)
  assert.equal(ok.ok, true)
  if (!ok.ok) return
  created.users.push(ok.owner.userId)
  created.workspaces.push(ok.owner.workspaceId)

  // Same workspace name, different email: the slug collides.
  const clash = await register(input('dupslug2', { workspaceName: first.workspaceName }))
  assert.equal(clash.ok, false)
  if (clash.ok) return
  assert.equal(clash.reason, 'WORKSPACE_NAME_TAKEN', 'a slug collision must not look like a server error')
})

test('a duplicate email is reported as such and creates nothing', async () => {
  const first = input('dupemail')
  const ok = await register(first)
  assert.equal(ok.ok, true)
  if (!ok.ok) return
  created.users.push(ok.owner.userId)
  created.workspaces.push(ok.owner.workspaceId)

  const workspacesBefore = await owner.workspace.count()

  // Same email, a different workspace name — so only the email can conflict.
  const clash = await register(input('dupemail2', { email: first.email }))
  assert.equal(clash.ok, false)
  if (clash.ok) return
  assert.equal(clash.reason, 'EMAIL_TAKEN')

  // Nothing partial survived: no second workspace was committed.
  const workspacesAfter = await owner.workspace.count()
  assert.equal(workspacesAfter, workspacesBefore, 'a rejected registration left a workspace behind')
})

test('a failure at the last step rolls back workspace, user, brand and membership', async () => {
  // The failure is induced at the *final* insert, after the workspace, user, brand
  // and membership rows have all been written inside the transaction. That is the
  // strongest form of this test: if the transaction were not real, four committed
  // rows would survive.
  //
  // `RefreshToken.token` is unique, so reusing a token that already exists makes
  // the last statement fail for a genuine database reason rather than a contrived
  // one.
  const first = input('rollback_seed')
  const seeded = await register(first)
  assert.equal(seeded.ok, true)
  if (!seeded.ok) return
  created.users.push(seeded.owner.userId)
  created.workspaces.push(seeded.owner.workspaceId)

  const before = await Promise.all([
    owner.workspace.count(),
    owner.user.count(),
    owner.brand.count(),
    owner.brandMembership.count(),
    owner.refreshToken.count(),
  ])

  // Everything unique except the refresh token, which collides with the row above.
  const doomed = input('rollback', { refreshToken: first.refreshToken })
  const result = await register(doomed)

  assert.equal(result.ok, false, 'a duplicate refresh token should abort the registration')

  const after = await Promise.all([
    owner.workspace.count(),
    owner.user.count(),
    owner.brand.count(),
    owner.brandMembership.count(),
    owner.refreshToken.count(),
  ])
  assert.deepEqual(
    after,
    before,
    'a failure at the final insert committed partial records — the transaction is not atomic',
  )

  // And specifically nothing under the failed attempt's own identifiers.
  assert.equal(await owner.user.count({ where: { id: doomed.userId } }), 0, 'orphan user')
  assert.equal(
    await owner.workspace.count({ where: { slug: toSlug(doomed.workspaceName)! } }),
    0,
    'orphan workspace — this is the exact partial-account state the fix prevents',
  )
  assert.equal(await owner.user.count({ where: { email: doomed.email.toLowerCase() } }), 0)
})

test('an unusable workspace name is refused before any write', async () => {
  const before = await owner.workspace.count()

  for (const workspaceName of ['   ', '!!!', '---', '…']) {
    const result = await register(input(`badname-${encodeURIComponent(workspaceName)}`, { workspaceName }))
    assert.equal(result.ok, false, `"${workspaceName}" should not be a usable workspace name`)
    if (!result.ok) assert.equal(result.reason, 'WORKSPACE_NAME_INVALID')
  }

  assert.equal(await owner.workspace.count(), before, 'a rejected name still created a workspace')
})

test('slugs satisfy the database constraints they are written into', () => {
  // `Brand_slug_normalized` is `^[a-z0-9]+(-[a-z0-9]+)*$`. The previous
  // implementation only lowercased and replaced whitespace, so "Acme, Inc."
  // produced "acme,-inc." and would have been rejected outright.
  const cases: Array<[string, string]> = [
    ['Acme Corp', 'acme-corp'],
    ['Acme, Inc.', 'acme-inc'],
    ['  Spaced   Out  ', 'spaced-out'],
    ['Über Brand', 'uber-brand'],
    ['Acme/Widgets', 'acme-widgets'],
    ['Multi---Dash', 'multi-dash'],
  ]
  for (const [raw, expected] of cases) {
    const slug = toSlug(raw)
    assert.equal(slug, expected, `toSlug(${JSON.stringify(raw)})`)
    assert.match(slug!, /^[a-z0-9]+(-[a-z0-9]+)*$/)
  }

  for (const empty of ['', '   ', '!!!', '...']) {
    assert.equal(toSlug(empty), null, `${JSON.stringify(empty)} should yield no slug`)
  }

  // Long names are truncated without leaving a trailing separator.
  const long = toSlug('word '.repeat(60))!
  assert.ok(long.length <= 60)
  assert.doesNotMatch(long, /-$/)
})

test('every record this suite created is namespaced for cleanup', async () => {
  // Cleanup in `after` matches on this run's id, so the guarantee worth asserting
  // is that nothing was created outside that namespace.
  const prefix = RUN_ID.toLowerCase()

  const mine = await owner.workspace.findMany({
    where: { slug: { startsWith: prefix } },
    select: { id: true },
  })
  for (const ws of mine) {
    assert.ok(
      created.workspaces.includes(ws.id),
      `workspace ${ws.id} carries this run's prefix but is not tracked for cleanup`,
    )
  }

  // No probe address from the earlier manual HTTP reproduction may remain.
  assert.equal(
    await owner.user.count({ where: { email: { startsWith: 'p9-register-probe-' } } }),
    0,
    'a manual HTTP probe account was left behind',
  )
  void id
})
