/**
 * What registration tells the browser, and what it must never tell it.
 *
 * The live failure was `500 {"error":"Failed to create workspace"}` for a cause
 * that had nothing to do with workspaces: the Phase 0 capability guard was off, the
 * first query threw, `createWorkspace` swallowed it and returned `null`, and the
 * route reported workspace creation as the culprit. Login had the same shape —
 * a database outage surfaced as "Invalid credentials".
 *
 * These tests pin the classification and the status mapping, so a driver error can
 * never again be reported as the wrong thing, and no Prisma or Postgres text can
 * reach the response body.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { createHarness } from './helpers/service-harness'

type RegistrationModule = typeof import('@/lib/db/registration')
type ControlsModule = typeof import('@/lib/safety/controls')

const VALID = {
  userId: '11111111-1111-4111-8111-111111111111',
  name: 'Owner',
  email: 'owner@example.invalid',
  passwordHash: '$2a$10$unitTestOnlyHashNotUsableXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX',
  workspaceName: 'Unit Workspace',
  verifyToken: 'verify-token-abc',
  verifyTokenExpiry: new Date(Date.now() + 86_400_000),
  refreshToken: 'refresh-token-abc',
  refreshTokenExpiry: new Date(Date.now() + 3_600_000),
}

function wire() {
  const h = createHarness()
  return {
    h,
    reg: h.load<RegistrationModule>('lib/db/registration.js'),
    controls: h.load<ControlsModule>('lib/safety/controls.js'),
  }
}

// ── slug rules the database actually enforces ───────────────────────────────

test('toSlug produces slugs the Brand constraint accepts', () => {
  const { reg } = wire()
  // Brand_slug_normalized is ^[a-z0-9]+(-[a-z0-9]+)*$. The old slugify only
  // lowercased and replaced whitespace, so "Acme, Inc." became "acme,-inc." —
  // rejected by that constraint the moment a brand was created from it.
  for (const raw of ['Acme, Inc.', 'Acme/Widgets', '  Spaced  Out ', 'Über Brand', 'A__B', 'Multi---Dash']) {
    const slug = reg.toSlug(raw)
    assert.ok(slug, `${raw} produced no slug`)
    assert.match(slug, /^[a-z0-9]+(-[a-z0-9]+)*$/, `${raw} -> ${slug}`)
  }
})

test('toSlug refuses names with nothing usable in them', () => {
  const { reg } = wire()
  for (const raw of ['', '   ', '!!!', '---', '...']) {
    assert.equal(reg.toSlug(raw), null, JSON.stringify(raw))
  }
})

// ── the capability guard must not masquerade as a workspace failure ─────────

test('the capability guard is classified as UNAVAILABLE, not a workspace error', async () => {
  const { reg, controls } = wire()

  // This is the exact live bug. `lib/db/client.ts` throws this message when
  // DATABASE_OPERATIONS_ENABLED is off; the old code caught it, returned null, and
  // the route answered `500 Failed to create workspace`. It must be UNAVAILABLE.
  const guardError = new Error(controls.DATABASE_OPERATIONS_DISABLED_MESSAGE)
  assert.equal(reg.classifyRegistrationError(guardError), 'UNAVAILABLE')

  // And the message really is the one the guard throws, not a copy that has drifted.
  assert.match(controls.DATABASE_OPERATIONS_DISABLED_MESSAGE, /disabled by the server safety control/)
})

test('unique violations are attributed to the right field', async () => {
  const { reg } = wire()
  const { Prisma } = require('@prisma/client') as typeof import('@prisma/client')

  const conflict = (target: unknown) =>
    new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
      code: 'P2002',
      clientVersion: 'test',
      meta: { target },
    })

  assert.equal(reg.classifyRegistrationError(conflict(['email'])), 'EMAIL_TAKEN')
  assert.equal(reg.classifyRegistrationError(conflict(['slug'])), 'WORKSPACE_NAME_TAKEN')
  assert.equal(reg.classifyRegistrationError(conflict('Workspace_slug_key')), 'WORKSPACE_NAME_TAKEN')
  // Pooled connections sometimes omit `target`; the email is already checked
  // before the transaction, so an unattributed conflict is the slug.
  assert.equal(reg.classifyRegistrationError(conflict(undefined)), 'WORKSPACE_NAME_TAKEN')
})

test('an unrecognised failure is ERROR, never something more specific', async () => {
  const { reg } = wire()
  assert.equal(reg.classifyRegistrationError(new Error('socket hang up')), 'ERROR')
  assert.equal(reg.classifyRegistrationError(new TypeError('boom')), 'ERROR')
  assert.equal(reg.classifyRegistrationError('a string'), 'ERROR')
  assert.equal(reg.classifyRegistrationError(null), 'ERROR')
})

test('an unusable workspace name is refused without touching the database', async () => {
  const { reg, h } = wire()
  const result = await reg.registerWorkspaceOwner({ ...VALID, workspaceName: '   ' })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.reason, 'WORKSPACE_NAME_INVALID')
  assert.equal(h.prisma.workspace.rows.length, 0, 'a rejected name still wrote a workspace')
  assert.equal(h.prisma.user.rows.length, 0)
})

test('a duplicate email is reported as EMAIL_TAKEN and writes nothing', async () => {
  const { reg, h } = wire()
  h.prisma.user.rows.push({
    id: 'existing',
    email: VALID.email,
    name: 'Existing',
    role: 'ADMIN',
    workspaceId: 'ws-existing',
    passwordHash: 'x',
  })

  const result = await reg.registerWorkspaceOwner({ ...VALID })
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.reason, 'EMAIL_TAKEN')
  assert.equal(h.prisma.workspace.rows.length, 0, 'a duplicate signup created a workspace')
})

test('no classification leaks a driver message', async () => {
  const { reg, controls } = wire()
  const { Prisma } = require('@prisma/client') as typeof import('@prisma/client')

  const samples: unknown[] = [
    new Error(controls.DATABASE_OPERATIONS_DISABLED_MESSAGE),
    new Prisma.PrismaClientKnownRequestError('Unique constraint failed on the fields: (`email`)', {
      code: 'P2002',
      clientVersion: 'test',
      meta: { target: ['email'] },
    }),
    new Error('relation "Workspace" violates check constraint "Workspace_slug_present"'),
  ]

  const allowed = ['EMAIL_TAKEN', 'WORKSPACE_NAME_TAKEN', 'WORKSPACE_NAME_INVALID', 'UNAVAILABLE', 'ERROR']
  for (const sample of samples) {
    const reason = reg.classifyRegistrationError(sample)
    assert.ok(allowed.includes(reason), `unexpected reason ${reason}`)
    // A reason is a closed token, never free text carrying column or table names.
    assert.doesNotMatch(reason, /prisma|postgres|constraint|relation|column|invalid `/i)
  }
})

// ── a successful registration, through the real service ─────────────────────

test('a successful registration creates every required record with the right links', async () => {
  const { reg, h } = wire()

  const result = await reg.registerWorkspaceOwner({ ...VALID })
  assert.equal(result.ok, true, result.ok ? '' : `failed: ${result.reason}`)
  if (!result.ok) return

  const { owner } = result
  assert.equal(owner.userId, VALID.userId, 'the caller-supplied id must be used, or the tokens are wrong')
  assert.equal(owner.role, 'ADMIN')
  assert.equal(owner.sessionVersion, 0, 'new credentials must carry generation 0')

  const workspace = h.prisma.workspace.rows[0]!
  const user = h.prisma.user.rows[0]!
  const brand = h.prisma.brand.rows[0]!
  const membership = h.prisma.brandMembership.rows[0]!
  const token = h.prisma.refreshToken.rows[0]!

  assert.equal(h.prisma.workspace.rows.length, 1)
  assert.equal(h.prisma.brand.rows.length, 1, 'a new workspace must get exactly one brand')
  assert.equal(h.prisma.brandMembership.rows.length, 1)
  assert.equal(h.prisma.refreshToken.rows.length, 1, 'the session must be written with the account')

  assert.equal(user['role'], 'ADMIN')
  assert.equal(user['workspaceId'], workspace['id'])
  assert.equal(user['email'], VALID.email.toLowerCase(), 'the email must be stored normalised')
  assert.equal(user['verifyToken'], VALID.verifyToken)
  assert.equal(user['sessionVersion'], 0)

  assert.equal(brand['workspaceId'], workspace['id'], 'brand attached to the wrong workspace')
  assert.equal(brand['status'], 'ACTIVE')
  assert.equal(membership['userId'], user['id'])
  assert.equal(membership['brandId'], brand['id'])
  assert.equal(membership['workspaceId'], workspace['id'])
  assert.equal(token['userId'], user['id'])
})

test('the email is normalised so a case variant cannot register twice', async () => {
  const { reg, h } = wire()

  const first = await reg.registerWorkspaceOwner({ ...VALID, email: 'Owner@Example.Invalid' })
  assert.equal(first.ok, true)
  assert.equal(h.prisma.user.rows[0]!['email'], 'owner@example.invalid')

  const second = await reg.registerWorkspaceOwner({
    ...VALID,
    userId: '22222222-2222-4222-8222-222222222222',
    email: 'OWNER@EXAMPLE.INVALID',
    workspaceName: 'Another Workspace',
  })
  assert.equal(second.ok, false)
  if (second.ok) return
  assert.equal(second.reason, 'EMAIL_TAKEN', 'a case variant registered a second account')
})

test('registration contacts no provider', async () => {
  const { reg, h } = wire()
  const result = await reg.registerWorkspaceOwner({ ...VALID })
  assert.equal(result.ok, true)
  // Sending is the route's concern, after the commit. The service must not send.
  assert.deepEqual(h.provider.calls, [], 'the registration service contacted a provider')
})

test('a new workspace is isolated from an existing one', async () => {
  const { reg, h } = wire()

  // A pre-existing tenant with its own brand and lead.
  h.prisma.workspace.rows.push({ id: 'ws-other', name: 'Other', slug: 'other' })
  h.prisma.brand.rows.push({ id: 'brand-other', workspaceId: 'ws-other', name: 'Other', slug: 'other', status: 'ACTIVE' })

  const result = await reg.registerWorkspaceOwner({ ...VALID })
  assert.equal(result.ok, true)
  if (!result.ok) return

  assert.notEqual(result.owner.workspaceId, 'ws-other')
  assert.notEqual(result.owner.brandId, 'brand-other')

  // The new owner's membership grants access to their own brand only.
  const memberships = h.prisma.brandMembership.rows.filter((r) => r['userId'] === result.owner.userId)
  assert.equal(memberships.length, 1)
  assert.equal(memberships[0]!['brandId'], result.owner.brandId)
  assert.notEqual(memberships[0]!['brandId'], 'brand-other', 'the new owner was granted another tenant’s brand')
})

test('the register route never returns the verification token or URL', () => {
  // Returning the link in the 201 body let anyone register and "verify" an
  // address they do not own. The link may only travel by email.
  const source = readFileSync(
    path.join(process.cwd(), 'app', 'api', 'auth', 'register', 'route.ts'),
    'utf8',
  )
  assert.doesNotMatch(source, /^\s*verifyUrl,/m, 'verifyUrl must not be a response field')
  assert.doesNotMatch(source, /^\s*verifyToken: owner\./m, 'verifyToken must not be a response field')
  assert.match(source, /sendVerificationEmail\(\{[^}]*fullVerifyUrl/)
})
