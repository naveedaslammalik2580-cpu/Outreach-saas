import { prisma } from '@/lib/db/client'

export const DEFAULT_TTL_MS = 120_000 // 2 minutes — enough for any single job run

/**
 * Distributed job locks that never delete a row.
 *
 * Why the previous design could not work
 * -------------------------------------
 * The original lock deleted rows: `deleteMany` to clear an expired lock,
 * `delete` to release, `deleteMany` to sweep. `outreach_worker` holds `DELETE`
 * on **zero** tables, deliberately, so `acquireJobLock` would have failed on its
 * first call the moment `BACKGROUND_JOBS_ENABLED` was turned on. Phase 8A
 * confirmed that live: `DELETE FROM "JobLock"` as the worker returns `42501`.
 *
 * The fix is to treat a lock row as permanent state whose `expiresAt` says
 * whether it is held, rather than as a row whose existence says so. Acquiring is
 * an INSERT-or-conditional-UPDATE, releasing pushes `expiresAt` into the past,
 * and nothing is ever removed. The worker needs only `INSERT` and `UPDATE`,
 * which it already has.
 *
 * Table growth is bounded by the number of distinct job names — five — so there
 * is nothing to sweep.
 *
 * Atomicity
 * ---------
 * Acquisition is a single statement:
 *
 *   INSERT ... ON CONFLICT (name) DO UPDATE SET ... WHERE "JobLock"."expiresAt" <= now()
 *
 * `ON CONFLICT DO UPDATE` takes a row-level lock on the conflicting row, so two
 * workers racing on the same name are serialised by the database. The first
 * evaluates the `WHERE` and wins or loses; the second then sees the first's
 * state. `RETURNING` yields a row only when this caller actually took the lock,
 * so exactly one winner is guaranteed without a transaction, an in-process
 * mutex, or a read-then-write race.
 *
 * All timing uses `now()` — database time — so clock skew between application
 * instances cannot let one steal a live lock or expire its own early. No CHECK
 * constraint is involved; expiry is evaluated per statement, not enforced on the
 * row.
 *
 * Ownership
 * ---------
 * Each acquisition mints a fresh token stored in `lockedBy`. Renew and release
 * both require a matching token, so a worker that lost its lock to expiry cannot
 * later release or extend the lock that another worker now holds.
 *
 * Crash recovery
 * --------------
 * A worker that dies mid-job never runs its release. The row stays with
 * `expiresAt` in the future until the TTL elapses, so the job is skipped for at
 * most `ttlMs`; the next tick after that reclaims it through the
 * `expiresAt <= now()` branch. That is the only recovery path and it needs no
 * operator action. The cost of a crash is therefore bounded delay, never a
 * permanently stuck job — which is exactly what the delete-based design risked
 * if a crash happened to leave a row behind that nothing could remove.
 *
 * A job that runs longer than its TTL will have its lock considered expired and
 * may be started concurrently by another instance. Jobs must therefore either
 * finish well inside the TTL or call `renewJobLock` while working.
 */

/** A held lock. `token` must be presented to renew or release it. */
export interface JobLockHandle {
  name: string
  token: string
}

/** Identifies the acquiring process for diagnostics, plus a unique token. */
function mintToken(): string {
  const host = process.env.HOSTNAME ?? 'unknown'
  const unique =
    globalThis.crypto?.randomUUID?.() ??
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  return `${host}:${process.pid}:${unique}`
}

/**
 * Attempt to acquire a distributed job lock backed by the database.
 *
 * Returns a handle when this caller holds the lock, or `null` when another
 * instance holds a lock that has not yet expired. Safe across instances: only
 * one caller can win for a given name.
 */
export async function acquireJobLock(
  name: string,
  ttlMs: number = DEFAULT_TTL_MS,
): Promise<JobLockHandle | null> {
  const token = mintToken()
  const ttlSeconds = Math.max(1, Math.ceil(ttlMs / 1000))

  try {
    // One statement, so there is no window between deciding and taking.
    const rows = await prisma.$queryRaw<Array<{ name: string }>>`
      INSERT INTO "JobLock" ("name", "lockedAt", "expiresAt", "lockedBy")
      VALUES (${name}, now(), now() + make_interval(secs => ${ttlSeconds}::double precision), ${token})
      ON CONFLICT ("name") DO UPDATE
        SET "lockedAt" = now(),
            "expiresAt" = now() + make_interval(secs => ${ttlSeconds}::double precision),
            "lockedBy"  = ${token}
        WHERE "JobLock"."expiresAt" <= now()
      RETURNING "name"
    `

    return rows.length > 0 ? { name, token } : null
  } catch (err) {
    // A real failure (no permission, no connection) is not the same as losing
    // the race, but both mean "do not run". Log and decline.
    console.warn(`[job:lock] Could not acquire lock "${name}":`, err)
    return null
  }
}

/**
 * Extend a held lock.
 *
 * Only the current holder can renew, and only while the lock is still live — a
 * holder that has already lapsed must re-acquire rather than silently reclaim a
 * lock another worker may now own. Returns false if the lock was lost.
 */
export async function renewJobLock(
  handle: JobLockHandle,
  ttlMs: number = DEFAULT_TTL_MS,
): Promise<boolean> {
  const ttlSeconds = Math.max(1, Math.ceil(ttlMs / 1000))

  try {
    const updated = await prisma.$executeRaw`
      UPDATE "JobLock"
         SET "expiresAt" = now() + make_interval(secs => ${ttlSeconds}::double precision)
       WHERE "name" = ${handle.name}
         AND "lockedBy" = ${handle.token}
         AND "expiresAt" > now()
    `
    return updated > 0
  } catch (err) {
    console.warn(`[job:lock] Could not renew lock "${handle.name}":`, err)
    return false
  }
}

/**
 * Release a job lock so the next tick can run immediately.
 *
 * Expires the row instead of deleting it, which is what keeps the worker role
 * free of any `DELETE` grant. Conditional on the token, so a stale holder cannot
 * release a lock that has since been taken by someone else. Failures are
 * swallowed: the TTL expires the lock anyway, so the worst case is a delayed
 * next tick rather than a stuck job.
 */
export async function releaseJobLock(handle: JobLockHandle): Promise<boolean> {
  try {
    const updated = await prisma.$executeRaw`
      UPDATE "JobLock"
         SET "expiresAt" = now() - make_interval(secs => 1::double precision)
       WHERE "name" = ${handle.name}
         AND "lockedBy" = ${handle.token}
    `
    return updated > 0
  } catch {
    // Lock will expire on its own; nothing to recover.
    return false
  }
}

/**
 * How many lock rows are currently expired.
 *
 * Kept as an observability helper. It no longer removes anything: rows are
 * bounded by the number of job names, and removing them would require a `DELETE`
 * grant the worker must not have. Counting is a read, so it works on either
 * identity.
 */
export async function countExpiredJobLocks(): Promise<number> {
  try {
    return await prisma.jobLock.count({ where: { expiresAt: { lte: new Date() } } })
  } catch {
    return 0
  }
}
