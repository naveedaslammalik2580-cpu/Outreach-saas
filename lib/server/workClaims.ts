/** Acquire, renew and finish work only while the caller owns the lease. */
import { WorkItemState } from '@prisma/client'
import { prisma } from '@/lib/db/client'

/** How long a claim is valid before another worker may take over. */
export const LEASE_MS = 2 * 60 * 1000

/**
 * A claim token unique to one run.
 *
 * Conditional finishing compares `claimedBy`, so the token must never repeat
 * across runs: a stale worker from an earlier run must not match a fresh
 * claim that happens to carry the same worker name.
 */
export function mintWorkerId(prefix: string): string {
  const unique =
    globalThis.crypto?.randomUUID?.() ??
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  return `${prefix}:${unique}`
}

/**
 * Extends a claim this worker still holds. Returns false when the item has
 * been reclaimed or finished by someone else — the caller must then stop
 * without sending or writing any outcome.
 */
export async function renewWorkItemLease(id: string, workerId: string): Promise<boolean> {
  const renewed = await prisma.sendWorkItem.updateMany({
    where: { id, claimedBy: workerId, state: WorkItemState.CLAIMED },
    data: { leaseExpiresAt: new Date(Date.now() + LEASE_MS) },
  })
  return renewed.count === 1
}

/**
 * Writes an outcome only if this worker still holds the claim.
 *
 * This is the fence against the lease-expiry race: if processing outlived
 * the lease and another worker reclaimed (or already finished) the item,
 * this update matches zero rows and the newer owner's state stands.
 */
/** The outcome fields a finishing worker may write. */
export interface WorkItemOutcome {
  state: WorkItemState
  lastError?: string | null
  emailLogId?: string | null
  attempts?: number
  runAfter?: Date
  claimedBy?: string | null
  leaseExpiresAt?: Date | null
}

export async function finishClaimedWorkItem(
  id: string,
  workerId: string,
  data: WorkItemOutcome,
): Promise<boolean> {
  const updated = await prisma.sendWorkItem.updateMany({
    where: { id, claimedBy: workerId, state: WorkItemState.CLAIMED },
    data,
  })
  return updated.count === 1
}

/**
 * Claims one work item for this worker, or returns null.
 *
 * The `updateMany` filter is the lock: it matches only rows that are still
 * claimable, so a second worker racing for the same row updates zero rows and
 * moves on.
 */
export async function claimOne(
  workerId: string,
  now: Date,
  scope: { batchId?: string; excludeIds?: string[]; claimedByBatch?: Map<string, number> } = {},
): Promise<string | null> {
  // Losing a claim race must not abandon the whole pass, and a stale
  // candidate must never be claimed after another worker deferred it:
  // the claim update re-asserts runAfter as well as state/lease.
  const tried: string[] = [...(scope.excludeIds ?? [])]
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidates = await prisma.sendWorkItem.findMany({
      where: {
        state: { in: [WorkItemState.PENDING, WorkItemState.CLAIMED] },
        runAfter: { lte: now },
        ...(scope.batchId ? { batchId: scope.batchId } : {}),
        ...(tried.length ? { id: { notIn: tried } } : {}),
        OR: [{ state: WorkItemState.PENDING }, { leaseExpiresAt: { lt: now } }],
      },
      orderBy: { runAfter: 'asc' },
      take: scope.claimedByBatch ? 50 : 1,
      select: { id: true, batchId: true, state: true, leaseExpiresAt: true },
    })
    // Fairness within a pass: among the oldest due window, prefer the batch
    // this pass has claimed least, so one large batch cannot monopolize a
    // shared mailbox while another approved batch starves. Quota itself is
    // still enforced atomically at dispatch.
    const candidate = scope.claimedByBatch
      ? [...candidates].sort(
          (a, b) =>
            (scope.claimedByBatch!.get(a.batchId ?? '') ?? 0) -
            (scope.claimedByBatch!.get(b.batchId ?? '') ?? 0),
        )[0]
      : candidates[0]
    if (!candidate) return null
    tried.push(candidate.id)

    const claim = await prisma.sendWorkItem.updateMany({
      where: {
        id: candidate.id,
        runAfter: { lte: now },
        // Re-assert the claimable condition; this is what makes it atomic.
        OR: [{ state: WorkItemState.PENDING }, { leaseExpiresAt: { lt: now } }],
      },
      data: {
        state: WorkItemState.CLAIMED,
        claimedBy: workerId,
        claimedAt: now,
        leaseExpiresAt: new Date(now.getTime() + LEASE_MS),
      },
    })
    if (claim.count === 1) {
      if (scope.claimedByBatch) {
        const key = candidate.batchId ?? ''
        scope.claimedByBatch.set(key, (scope.claimedByBatch.get(key) ?? 0) + 1)
      }
      return candidate.id
    }
  }
  return null
}
