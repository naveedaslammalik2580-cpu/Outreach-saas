/**
 * A database outage must never be reported as a wrong password.
 *
 * `getUserByEmail` ended in `catch { return null }`, so the login route could not
 * tell "no such user" from "the database refused the query" and answered
 * `401 Invalid credentials` for both. Measured live: with
 * `DATABASE_OPERATIONS_ENABLED` unset, registration correctly returned 503 while
 * login still claimed the seeded administrator's credentials were invalid.
 *
 * These tests pin the predicate that separates the two, and the lookup that now
 * raises rather than flattening. What they deliberately do **not** change is that a
 * missing account and a wrong password stay identical to the caller — that
 * sameness is what stops the endpoint being used to enumerate addresses.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { createHarness } from './helpers/service-harness'

type AvailabilityModule = typeof import('@/lib/db/availability')
type ControlsModule = typeof import('@/lib/safety/controls')

function wire() {
  const h = createHarness()
  return {
    h,
    avail: h.load<AvailabilityModule>('lib/db/availability.js'),
    controls: h.load<ControlsModule>('lib/safety/controls.js'),
  }
}

test('the capability guard counts as unavailability', () => {
  const { avail, controls } = wire()
  const guard = new Error(controls.DATABASE_OPERATIONS_DISABLED_MESSAGE)

  assert.equal(avail.isDatabaseUnavailable(guard), true)
  // And the message is the real one, not a copy that has drifted apart.
  assert.match(controls.DATABASE_OPERATIONS_DISABLED_MESSAGE, /disabled by the server safety control/)
})

test('connection-level Prisma failures count as unavailability', () => {
  const { avail } = wire()
  const { Prisma } = require('@prisma/client') as typeof import('@prisma/client')

  const init = new Prisma.PrismaClientInitializationError('cannot connect', 'test')
  assert.equal(avail.isDatabaseUnavailable(init), true)

  for (const code of ['P1001', 'P1002', 'P1017']) {
    const err = new Prisma.PrismaClientKnownRequestError(`connection issue ${code}`, {
      code,
      clientVersion: 'test',
    })
    assert.equal(avail.isDatabaseUnavailable(err), true, `${code} should be unavailability`)
  }
})

test('a real answer is never mistaken for unavailability', () => {
  const { avail } = wire()
  const { Prisma } = require('@prisma/client') as typeof import('@prisma/client')

  // These are genuine outcomes the caller must keep handling itself. Treating any
  // of them as an outage would turn a duplicate email or a missing row into a 503.
  const realAnswers = [
    new Prisma.PrismaClientKnownRequestError('unique violation', { code: 'P2002', clientVersion: 'test' }),
    new Prisma.PrismaClientKnownRequestError('not found', { code: 'P2025', clientVersion: 'test' }),
    new Prisma.PrismaClientKnownRequestError('fk violation', { code: 'P2003', clientVersion: 'test' }),
    new Error('some unrelated bug'),
    new TypeError('boom'),
    'a string',
    null,
    undefined,
  ]
  for (const answer of realAnswers) {
    assert.equal(
      avail.isDatabaseUnavailable(answer),
      false,
      `${String(answer)} must not be classified as unavailability`,
    )
  }
})

test('findUserForAuthentication raises on unavailability instead of returning null', async () => {
  const { h } = wire()
  const users = h.load<typeof import('@/lib/db/users')>('lib/db/users.js')
  const { DatabaseUnavailableError } = h.load<AvailabilityModule>('lib/db/availability.js')

  // Make the lookup fail the way an unreachable database does.
  const { Prisma } = require('@prisma/client') as typeof import('@prisma/client')
  h.prisma.user.findUnique = async () => {
    throw new Prisma.PrismaClientInitializationError('cannot connect', 'test')
  }

  await assert.rejects(
    () => users.findUserForAuthentication('someone@example.invalid'),
    (e: unknown) => {
      assert.ok(
        e instanceof DatabaseUnavailableError,
        'an unreachable database must raise, or login cannot tell it from a bad password',
      )
      return true
    },
  )
})

test('findUserForAuthentication returns null only when there is genuinely no user', async () => {
  const { h } = wire()
  const users = h.load<typeof import('@/lib/db/users')>('lib/db/users.js')

  // Nothing seeded: a null here means "no such account", which is the only
  // meaning the login route is allowed to read from it.
  assert.equal(await users.findUserForAuthentication('nobody@example.invalid'), null)

  h.prisma.user.rows.push({
    id: 'u1',
    email: 'someone@example.invalid',
    name: 'Someone',
    role: 'USER',
    workspaceId: 'ws1',
    passwordHash: 'not-a-real-hash',
  })
  const found = await users.findUserForAuthentication('someone@example.invalid')
  assert.ok(found, 'an existing account was not found')
  assert.equal(found!['email'], 'someone@example.invalid')
})

test('an unexpected lookup failure is re-raised, not silently swallowed', async () => {
  const { h } = wire()
  const users = h.load<typeof import('@/lib/db/users')>('lib/db/users.js')

  h.prisma.user.findUnique = async () => {
    throw new TypeError('a genuine bug')
  }

  // Not unavailability, so it must not become a 503 — and it must not become a
  // null that the caller would read as "no such user" either.
  await assert.rejects(
    () => users.findUserForAuthentication('someone@example.invalid'),
    /a genuine bug/,
  )
})
