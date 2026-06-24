import { prisma } from '@/lib/db/client'

const DEFAULT_TTL_MS = 120_000 // 2 minutes — enough for any single job run

/**
 * Attempt to acquire a distributed job lock backed by the database.
 * Safe across multiple app instances — only one wins the upsert race.
 *
 * Returns true when this caller holds the lock.
 * Returns false when another instance holds a non-expired lock.
 */
export async function acquireJobLock(
  name: string,
  ttlMs: number = DEFAULT_TTL_MS,
): Promise<boolean> {
  const now = new Date()
  const expiresAt = new Date(now.getTime() + ttlMs)
  const lockedBy = process.env.HOSTNAME ?? 'unknown'

  try {
    // Atomic: delete any expired lock then insert a new one.
    // Running both operations inside a transaction prevents the TOCTOU race
    // where two instances each see "no valid lock", then both insert and both
    // believe they hold it. Only one instance wins the CREATE — the other hits
    // a primary-key conflict and the transaction rolls back, returning false.
    await prisma.$transaction(async (tx) => {
      await tx.jobLock.deleteMany({
        where: { name, expiresAt: { lt: now } },
      })
      await tx.jobLock.create({
        data: { name, lockedAt: now, expiresAt, lockedBy },
      })
    })

    return true
  } catch (err) {
    // Unique-constraint violation means another instance holds a valid lock.
    console.warn(`[job:lock] Failed to acquire lock "${name}":`, err)
    return false
  }
}

/**
 * Release a job lock so the next scheduled tick can run immediately.
 * Failures are swallowed — the TTL will expire naturally.
 */
export async function releaseJobLock(name: string): Promise<void> {
  try {
    await prisma.jobLock.delete({ where: { name } })
  } catch {
    // Lock may have been deleted or never existed — safe to ignore
  }
}

/**
 * Remove all locks that have exceeded their TTL.
 * Call this periodically to keep the table clean (once per hour is enough).
 */
export async function cleanExpiredJobLocks(): Promise<number> {
  try {
    const result = await prisma.jobLock.deleteMany({
      where: { expiresAt: { lt: new Date() } },
    })
    return result.count
  } catch {
    return 0
  }
}
