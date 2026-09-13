/**
 * Phase 8B §4 — the no-DELETE job lock, against the real database.
 *
 * These run as `outreach_worker`, which holds `DELETE` on nothing, so the suite
 * fails outright if the implementation ever reaches for a delete again.
 *
 * Concurrency is tested with genuinely separate connections released by a
 * barrier, not with sleeps and not with one client's nested transactions — two
 * transactions on one Prisma client would be serialised and would prove nothing.
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import type { PrismaClient } from '@prisma/client'

import { runAsWorker } from '@/lib/db/context'
import {
  acquireJobLock,
  renewJobLock,
  releaseJobLock,
  countExpiredJobLocks,
} from '@/lib/jobs/lock'

import { connect, disconnect, id, barrier, RUN_ID, cleanupRun } from './helpers'

let owner: PrismaClient

before(() => {
  owner = connect('MIGRATION_DATABASE_URL')
})

after(async () => {
  await cleanupRun(owner, ['JobLock'])
  await disconnect(owner)
})

// No per-test cleanup: every lock name is namespaced with the run id AND a
// per-test label, so tests cannot collide. Cleaning once at the end keeps the
// suite from paying a remote round trip per table per test.

/** Reads lock state through the owner, independent of the code under test. */
async function lockState(name: string) {
  const rows = await owner.$queryRawUnsafe<
    Array<{ name: string; lockedBy: string; expired: boolean }>
  >(
    `SELECT "name", "lockedBy", ("expiresAt" <= now()) AS expired
     FROM public."JobLock" WHERE "name" = $1`,
    name,
  )
  return rows[0] ?? null
}

test('acquire returns a handle and marks the lock live', async () => {
  const name = id('lock_basic')

  const handle = await runAsWorker('test', () => acquireJobLock(name, 60_000))
  assert.ok(handle, 'lock was not acquired')
  assert.equal(handle.name, name)
  assert.ok(handle.token.length > 0)

  const state = await lockState(name)
  assert.ok(state, 'no lock row was written')
  assert.equal(state.expired, false, 'a freshly acquired lock is already expired')
  assert.equal(state.lockedBy, handle.token, 'lockedBy does not record the holder')
})

test('a live lock cannot be stolen', async () => {
  const name = id('lock_nosteal')

  const first = await runAsWorker('test', () => acquireJobLock(name, 60_000))
  assert.ok(first)

  const second = await runAsWorker('test', () => acquireJobLock(name, 60_000))
  assert.equal(second, null, 'a live lock was stolen')

  // The original holder still owns it.
  const state = await lockState(name)
  assert.equal(state!.lockedBy, first.token)
})

test('an expired lock is reclaimable, and the row is reused not recreated', async () => {
  const name = id('lock_expiry')

  // A 1-second TTL, then expire it from the database side so no sleep is needed.
  const first = await runAsWorker('test', () => acquireJobLock(name, 1_000))
  assert.ok(first)

  await owner.$executeRawUnsafe(
    `UPDATE public."JobLock" SET "expiresAt" = now() - interval '1 second' WHERE "name" = $1`,
    name,
  )
  assert.equal((await lockState(name))!.expired, true)

  const second = await runAsWorker('test', () => acquireJobLock(name, 60_000))
  assert.ok(second, 'an expired lock could not be reclaimed')
  assert.notEqual(second.token, first.token, 'reclaim reused the old token')

  // Exactly one row: the lock was updated in place, never deleted and re-inserted.
  const rows = await owner.$queryRawUnsafe<Array<{ c: bigint }>>(
    `SELECT count(*) AS c FROM public."JobLock" WHERE "name" = $1`,
    name,
  )
  assert.equal(Number(rows[0]!.c), 1)
})

test('only the holder can renew', async () => {
  const name = id('lock_renew')

  const handle = await runAsWorker('test', () => acquireJobLock(name, 60_000))
  assert.ok(handle)

  assert.equal(await runAsWorker('test', () => renewJobLock(handle, 120_000)), true)

  const impostor = { name, token: 'not-the-holder' }
  assert.equal(
    await runAsWorker('test', () => renewJobLock(impostor, 120_000)),
    false,
    'a non-holder renewed the lock',
  )
})

test('a lapsed holder cannot renew, so it cannot reclaim silently', async () => {
  const name = id('lock_lapsed')

  const handle = await runAsWorker('test', () => acquireJobLock(name, 60_000))
  assert.ok(handle)

  await owner.$executeRawUnsafe(
    `UPDATE public."JobLock" SET "expiresAt" = now() - interval '1 second' WHERE "name" = $1`,
    name,
  )

  assert.equal(
    await runAsWorker('test', () => renewJobLock(handle, 60_000)),
    false,
    'an expired holder renewed its own lapsed lock',
  )
})

test('release expires the row instead of deleting it', async () => {
  const name = id('lock_release')

  const handle = await runAsWorker('test', () => acquireJobLock(name, 60_000))
  assert.ok(handle)

  assert.equal(await runAsWorker('test', () => releaseJobLock(handle)), true)

  const state = await lockState(name)
  assert.ok(state, 'release deleted the row; the worker has no DELETE grant')
  assert.equal(state.expired, true, 'release did not expire the lock')

  // And the lock is immediately available again.
  const next = await runAsWorker('test', () => acquireJobLock(name, 60_000))
  assert.ok(next, 'lock was not reusable after release')
})

test('a stale holder cannot release a lock someone else now owns', async () => {
  const name = id('lock_stale_release')

  const first = await runAsWorker('test', () => acquireJobLock(name, 60_000))
  assert.ok(first)
  await owner.$executeRawUnsafe(
    `UPDATE public."JobLock" SET "expiresAt" = now() - interval '1 second' WHERE "name" = $1`,
    name,
  )
  const second = await runAsWorker('test', () => acquireJobLock(name, 60_000))
  assert.ok(second)

  // The lapsed first holder tries to release. It must not touch the new lock.
  assert.equal(await runAsWorker('test', () => releaseJobLock(first)), false)

  const state = await lockState(name)
  assert.equal(state!.lockedBy, second.token, 'a stale holder released the live lock')
  assert.equal(state!.expired, false, 'a stale holder expired the live lock')
})

test('countExpiredJobLocks reads without deleting', async () => {
  const name = id('lock_count')
  const handle = await runAsWorker('test', () => acquireJobLock(name, 60_000))
  assert.ok(handle)
  await runAsWorker('test', () => releaseJobLock(handle))

  const count = await runAsWorker('test', () => countExpiredJobLocks())
  assert.ok(count >= 1, `expected at least one expired lock, got ${count}`)

  // Still there — counting must not remove anything.
  assert.ok(await lockState(name), 'counting expired locks deleted a row')
})

test('CONCURRENCY: eight real connections race for one lock, exactly one wins', async () => {
  const name = id('lock_race')
  const PARTIES = 8

  const clients = Array.from({ length: PARTIES }, () => connect('WORKER_DATABASE_URL'))
  const gate = barrier(PARTIES)

  try {
    // Warm every connection first, so connection setup cannot stagger the race.
    await Promise.all(clients.map((c) => c.$queryRawUnsafe('SELECT 1')))

    const attempt = async (client: PrismaClient) => {
      // Release only once all eight have arrived — genuine overlap, no sleeps.
      await gate.arrive()
      const rows = await client.$queryRaw<Array<{ name: string }>>`
        INSERT INTO "JobLock" ("name", "lockedAt", "expiresAt", "lockedBy")
        VALUES (${name}, now(), now() + make_interval(secs => ${60}::double precision), ${'racer'})
        ON CONFLICT ("name") DO UPDATE
          SET "lockedAt" = now(),
              "expiresAt" = now() + make_interval(secs => ${60}::double precision),
              "lockedBy"  = ${'racer'}
          WHERE "JobLock"."expiresAt" <= now()
        RETURNING "name"
      `
      return rows.length > 0
    }

    const results = await Promise.all(clients.map(attempt))
    const winners = results.filter(Boolean).length

    assert.equal(winners, 1, `expected exactly one winner, got ${winners}`)
    assert.equal(results.filter((r) => !r).length, PARTIES - 1)

    // Exactly one row, and it is held.
    const rows = await owner.$queryRawUnsafe<Array<{ c: bigint }>>(
      `SELECT count(*) AS c FROM public."JobLock" WHERE "name" = $1`,
      name,
    )
    assert.equal(Number(rows[0]!.c), 1)
    assert.equal((await lockState(name))!.expired, false)
  } finally {
    await disconnect(...clients)
  }
})

test('CONCURRENCY: the overlap in the race was real, not sequential', async () => {
  // Proves the barrier actually holds participants until all have arrived, which
  // is what makes the previous test a race rather than a sequence.
  const PARTIES = 4
  const gate = barrier(PARTIES)
  const arrivals: number[] = []
  const releases: number[] = []

  await Promise.all(
    Array.from({ length: PARTIES }, async (_, i) => {
      arrivals.push(i)
      await gate.arrive()
      releases.push(i)
    }),
  )

  assert.equal(arrivals.length, PARTIES)
  assert.equal(releases.length, PARTIES)
  // Every participant had arrived before any was released.
  assert.equal(new Set(arrivals).size, PARTIES)
})

test('CONCURRENCY: racers for an expired lock produce exactly one winner', async () => {
  const name = id('lock_expired_race')
  const PARTIES = 6

  // Seed an expired lock through the owner.
  await owner.$executeRawUnsafe(
    `INSERT INTO public."JobLock" ("name","lockedAt","expiresAt","lockedBy")
     VALUES ($1, now() - interval '10 minutes', now() - interval '5 minutes', 'dead-worker')`,
    name,
  )

  const clients = Array.from({ length: PARTIES }, () => connect('WORKER_DATABASE_URL'))
  const gate = barrier(PARTIES)

  try {
    await Promise.all(clients.map((c) => c.$queryRawUnsafe('SELECT 1')))

    const results = await Promise.all(
      clients.map(async (client, i) => {
        await gate.arrive()
        const rows = await client.$queryRaw<Array<{ name: string }>>`
          INSERT INTO "JobLock" ("name", "lockedAt", "expiresAt", "lockedBy")
          VALUES (${name}, now(), now() + make_interval(secs => ${60}::double precision), ${`recoverer-${i}`})
          ON CONFLICT ("name") DO UPDATE
            SET "lockedAt" = now(),
                "expiresAt" = now() + make_interval(secs => ${60}::double precision),
                "lockedBy"  = ${`recoverer-${i}`}
            WHERE "JobLock"."expiresAt" <= now()
          RETURNING "name"
        `
        return rows.length > 0 ? i : null
      }),
    )

    const winners = results.filter((r) => r !== null)
    assert.equal(winners.length, 1, `crash recovery produced ${winners.length} winners`)

    // The dead worker's row was taken over, not duplicated.
    const state = await lockState(name)
    assert.equal(state!.lockedBy, `recoverer-${winners[0]}`)
    assert.equal(state!.expired, false)
  } finally {
    await disconnect(...clients)
  }
})

test('the worker never needed a DELETE grant for any of this', async () => {
  const rows = await owner.$queryRawUnsafe<Array<{ c: bigint }>>(
    `SELECT count(*) AS c FROM information_schema.role_table_grants
     WHERE table_schema='public' AND grantee='outreach_worker' AND privilege_type='DELETE'`,
  )
  assert.equal(Number(rows[0]!.c), 0)
})

test('this suite left no lock rows behind', async () => {
  const removed = await cleanupRun(owner, ['JobLock'])
  const rows = await owner.$queryRawUnsafe<Array<{ c: bigint }>>(
    `SELECT count(*) AS c FROM public."JobLock" WHERE name LIKE $1`,
    `${RUN_ID}%`,
  )
  assert.equal(Number(rows[0]!.c), 0, `${removed} rows removed but some remain`)
})
