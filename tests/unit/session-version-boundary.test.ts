/**
 * The session-version revocation boundary, through the real `withAuth` handler.
 *
 * Why this file exists
 * --------------------
 * `backend-revocation.test.ts` already covers the *rule* — it asserts
 * `Number.isInteger(tokenVersion) && tokenVersion === currentVersion` via a local
 * helper, and it uses the real `lib/auth/jwt` for claim-level rejection. What it
 * does not do is run the rule through the code that actually enforces it. So a
 * change to `lib/auth/withAuth.ts` could break authorization while every test in
 * that file still passed.
 *
 * These tests drive the real `withAuth` wrapper with real signed tokens and a
 * fake database, and assert on the HTTP status it returns. That is the handler
 * boundary: everything from "a request arrives with a token" to "the protected
 * handler runs, or does not" is exercised here. What is *not* in scope is real
 * connection-level concurrency, which lives in `tests/db/concurrency.test.ts`.
 *
 * `sessionsValidFrom` is deliberately never consulted. It is informational data
 * recording when a revocation last happened; the integer `sessionVersion` is the
 * authority, because a timestamp cannot distinguish a credential minted in the
 * same second as the reset that was meant to kill it.
 *
 * Every secret here is a fabricated test-only value, and every token is signed
 * locally. No real credential or environment value is read or printed.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { createHarness } from './helpers/service-harness'

type JwtModule = typeof import('@/lib/auth/jwt')
type AuthModule = typeof import('@/lib/auth/withAuth')

const USER = 'sv-user-1'
const OTHER = 'sv-user-2'
const WORKSPACE = 'sv-ws-1'

interface Wired {
  jwt: JwtModule
  withAuth: AuthModule['withAuth']
  setVersion: (userId: string, sessionVersion: number) => void
  setValidFrom: (userId: string, at: Date | null) => void
  call: (token: string | undefined) => Promise<number>
}

/**
 * Loads the real modules over a fake database holding two users.
 *
 * `call` returns only the HTTP status, which is all these assertions need and
 * keeps token values out of any failure message.
 */
function wire(initial: number, otherInitial = 0): Wired {
  const h = createHarness()

  h.prisma.user.rows.push(
    {
      id: USER,
      email: 'sv-user-1@example.invalid',
      passwordHash: 'not-a-real-hash',
      name: 'SV One',
      role: 'ADMIN',
      workspaceId: WORKSPACE,
      sessionVersion: initial,
      // Present, and deliberately stale relative to sessionVersion, so any test
      // that passed by consulting it would be visibly wrong.
      sessionsValidFrom: new Date('2000-01-01T00:00:00.000Z'),
    },
    {
      id: OTHER,
      email: 'sv-user-2@example.invalid',
      passwordHash: 'not-a-real-hash',
      name: 'SV Two',
      role: 'USER',
      workspaceId: WORKSPACE,
      sessionVersion: otherInitial,
      sessionsValidFrom: null,
    },
  )

  const jwt = h.load<JwtModule>('lib/auth/jwt.js')
  const { withAuth } = h.load<AuthModule>('lib/auth/withAuth.js')

  const rowFor = (userId: string) => {
    const row = h.prisma.user.rows.find((r) => r['id'] === userId)
    assert.ok(row, `no seeded user ${userId}`)
    return row
  }

  const setVersion = (userId: string, sessionVersion: number) => {
    rowFor(userId)['sessionVersion'] = sessionVersion
  }

  const setValidFrom = (userId: string, at: Date | null) => {
    rowFor(userId)['sessionsValidFrom'] = at
  }

  // A Bearer token, so the CSRF branch for cookie-authenticated writes is not
  // involved — this file is about the version check, nothing else.
  const call = async (token: string | undefined): Promise<number> => {
    const { NextRequest, NextResponse } = require('next/server') as typeof import('next/server')
    const handler = withAuth(async () => NextResponse.json({ ok: true }))
    const headers: Record<string, string> = {}
    if (token) headers['authorization'] = `Bearer ${token}`
    const request = new NextRequest('https://app.example.invalid/api/protected', {
      method: 'GET',
      headers,
    })
    const response = await handler(request)
    return response.status
  }

  return { jwt, withAuth, setVersion, setValidFrom, call }
}

/** Signs a token with an arbitrary `sv`, including values the issuers never mint. */
function signRaw(sv: unknown, userId = USER): string {
  const raw = require('jsonwebtoken') as typeof import('jsonwebtoken')
  const payload: Record<string, unknown> = {
    userId,
    workspaceId: WORKSPACE,
    email: 'sv-user-1@example.invalid',
  }
  if (sv !== undefined) payload['sv'] = sv
  return raw.sign(payload, process.env['JWT_ACCESS_SECRET']!, { expiresIn: '15m' })
}

// ── the happy path, so a 401 elsewhere means something ──────────────────────

test('a credential at the current generation is authorized', async () => {
  const w = wire(3)
  const token = w.jwt.generateAccessToken({
    userId: USER,
    workspaceId: WORKSPACE,
    email: 'sv-user-1@example.invalid',
    sv: 3,
  })
  assert.equal(await w.call(token), 200)
})

test('a request with no credential is refused', async () => {
  const w = wire(0)
  assert.equal(await w.call(undefined), 401)
})

// ── revocation ──────────────────────────────────────────────────────────────

test('a pre-reset access token is refused after the generation advances', async () => {
  const w = wire(3)
  const token = w.jwt.generateAccessToken({
    userId: USER,
    workspaceId: WORKSPACE,
    email: 'sv-user-1@example.invalid',
    sv: 3,
  })
  assert.equal(await w.call(token), 200, 'precondition: the token starts valid')

  // What a password reset does to the authoritative column.
  w.setVersion(USER, 4)

  assert.equal(await w.call(token), 401, 'a pre-reset token survived the reset')
})

test('a token minted in the same second as the reset is still refused', async () => {
  const w = wire(3)

  // Minted and invalidated within the same clock second, so `iat` and any
  // `sessionsValidFrom` timestamp are indistinguishable. The version is not.
  const token = w.jwt.generateAccessToken({
    userId: USER,
    workspaceId: WORKSPACE,
    email: 'sv-user-1@example.invalid',
    sv: 3,
  })
  w.setVersion(USER, 4)

  const decoded = w.jwt.verifyAccessToken(token)
  assert.equal(decoded?.sv, 3, 'the token carries the pre-reset generation')
  assert.equal(
    await w.call(token),
    401,
    'same-second revocation failed — this is the exact case a timestamp cannot catch',
  )
})

test('a credential issued after the reset is accepted at the new generation', async () => {
  const w = wire(3)
  w.setVersion(USER, 4)

  const reissued = w.jwt.generateAccessToken({
    userId: USER,
    workspaceId: WORKSPACE,
    email: 'sv-user-1@example.invalid',
    sv: 4,
  })
  assert.equal(await w.call(reissued), 200, 'a post-reset credential was rejected')
})

test('resetting one user does not disturb another', async () => {
  const w = wire(3, 0)
  const theirs = w.jwt.generateAccessToken({
    userId: OTHER,
    workspaceId: WORKSPACE,
    email: 'sv-user-2@example.invalid',
    sv: 0,
  })
  assert.equal(await w.call(theirs), 200, 'precondition')

  w.setVersion(USER, 4)

  assert.equal(await w.call(theirs), 200, 'another user’s session was collaterally revoked')
})

// ── malformed version claims ────────────────────────────────────────────────

test('a token with no version claim is refused by the handler', async () => {
  const w = wire(0)
  assert.equal(await w.call(signRaw(undefined)), 401)
})

test('a token with a non-integer version claim is refused by the handler', async () => {
  const w = wire(0)
  assert.equal(await w.call(signRaw('not-a-number')), 401)
  assert.equal(await w.call(signRaw(1.5)), 401)
  assert.equal(await w.call(signRaw(null)), 401)
})

test('a negative version claim is refused', async () => {
  // `Number.isInteger(-1)` is true, so this is not caught at the claim-parsing
  // stage. It is refused because it cannot equal a stored `sessionVersion`,
  // which the schema constrains to be non-negative
  // (`User_sessionVersion_nonnegative`). Worth pinning: the two checks together
  // are what close it, not either one alone.
  const w = wire(0)
  assert.equal(w.jwt.verifyAccessToken(signRaw(-1))?.sv, -1, 'parsing admits a negative integer')
  assert.equal(await w.call(signRaw(-1)), 401, 'a negative version was honoured')
})

test('a token for a user that no longer exists is refused', async () => {
  const w = wire(0)
  const orphan = w.jwt.generateAccessToken({
    userId: 'sv-user-does-not-exist',
    workspaceId: WORKSPACE,
    email: 'ghost@example.invalid',
    sv: 0,
  })
  assert.equal(await w.call(orphan), 401)
})

// ── sessionsValidFrom must not be load-bearing ──────────────────────────────

test('authorization ignores sessionsValidFrom entirely', async () => {
  const w = wire(5)

  // A token at the current generation, while `sessionsValidFrom` is set far in
  // the FUTURE. A timestamp-based check would reject this outright; the
  // version-based one must accept it, because no revocation has occurred.
  w.setValidFrom(USER, new Date('2099-01-01T00:00:00.000Z'))

  const token = w.jwt.generateAccessToken({
    userId: USER,
    workspaceId: WORKSPACE,
    email: 'sv-user-1@example.invalid',
    sv: 5,
  })
  assert.equal(
    await w.call(token),
    200,
    'authorization consulted sessionsValidFrom instead of sessionVersion',
  )
})
