/**
 * Daily send capacity: reservation, commit and release.
 *
 * All outreach reserves capacity on the same sender and workspace-local day.
 * A conditional increment serializes competing reservations on one row
 * and the cap cannot be overshot. A definite provider rejection releases the
 * reservation; an accepted or uncertain outcome keeps it (the message may
 * have gone out, and a later bounce does not refund a send the provider
 * already took).
 */
import type { Prisma, PrismaClient } from '@prisma/client'
import { prisma } from '@/lib/db/client'
import { effectiveSenderDailyLimit } from '@/lib/workflow/constants'

export { effectiveSenderDailyLimit }

type Db = PrismaClient | Prisma.TransactionClient

/** The workspace-local calendar day, as YYYY-MM-DD. */
export function workspaceDay(at: Date, timeZone: string): string {
  try {
    // en-CA yields ISO-ordered YYYY-MM-DD.
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(at)
  } catch {
    // An invalid stored timezone must not break sending; fall back to UTC.
    return at.toISOString().slice(0, 10)
  }
}

export interface SenderQuotaKey {
  workspaceId: string
  senderAccountId: string
  day: string
}

export interface DispatchQuota {
  sender: SenderQuotaKey & { limit: number }
}

export interface ReservationResult {
  ok: boolean
  /** Which counter refused, when one did. */
  scope?: 'sender'
  /** Count on the refusing (or sender) counter after the attempt. */
  used: number
  limit: number
  reason?: 'THRESHOLD_REACHED'
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'P2002'
  )
}

/** Reserve before dispatch. Database errors must block the send. */
export async function reserveDispatchCapacity(
  quota: DispatchQuota,
  db: Db = prisma,
): Promise<ReservationResult> {
  const sender = await reserveSenderWithin(db, quota.sender, quota.sender.limit)
  if (!sender.ok) return { ...sender, scope: 'sender' }
  return { ok: true, used: sender.used, limit: quota.sender.limit }
}

async function reserveSenderWithin(
  db: Db,
  key: SenderQuotaKey,
  limit: number,
): Promise<ReservationResult> {
  if (limit <= 0) return { ok: false, used: 0, limit, reason: 'THRESHOLD_REACHED' }
  // Make sure the counter row exists so the conditional update has something
  // to match. Losing the create race is fine — the winner's row is the one
  // both callers then contend on.
  const { workspaceId, senderAccountId, day } = key
  try {
    await db.senderAccountDayUsage.create({ data: { workspaceId, senderAccountId, day, count: 0 } })
  } catch (error) {
    if (!isUniqueViolation(error)) throw error
  }
  const { count } = await db.senderAccountDayUsage.updateMany({
    where: { workspaceId, senderAccountId, day, count: { lt: limit } },
    data: { count: { increment: 1 } },
  })
  const row = await db.senderAccountDayUsage.findUnique({
    where: {
      workspaceId_senderAccountId_day: {
        workspaceId: key.workspaceId,
        senderAccountId: key.senderAccountId,
        day: key.day,
      },
    },
    select: { count: true },
  })
  if (count !== 1) {
    return { ok: false, used: row?.count ?? limit, limit, reason: 'THRESHOLD_REACHED' }
  }
  return { ok: true, used: row?.count ?? 1, limit }
}

/**
 * Converts a reservation into an accepted send. The reservation already
 * counts, and an accepted send is never refunded, so there is nothing to
 * move — this exists so the dispatch call site states the settlement
 * explicitly, mirroring `releaseDispatchCapacity`.
 */
export async function commitDispatchCapacity(_quota: DispatchQuota): Promise<void> {
  // Intentionally empty: see above.
}

/**
 * Gives capacity back for an attempt the provider definitively rejected.
 *
 * Never called for an uncertain outcome: if the message may have been
 * accepted, the reservation stays taken until reconciliation resolves it.
 * Floored at zero so a double release cannot mint capacity.
 */
export async function releaseDispatchCapacity(
  quota: DispatchQuota,
  db: Db = prisma,
): Promise<void> {
  await releaseSenderWithin(db, quota.sender)
}

async function releaseSenderWithin(db: Db, key: SenderQuotaKey): Promise<void> {
  const { workspaceId, senderAccountId, day } = key
  await db.senderAccountDayUsage.updateMany({
    where: { workspaceId, senderAccountId, day, count: { gt: 0 } },
    data: { count: { decrement: 1 } },
  })
}

/**
 * Current sender usage without taking any capacity. Shared across users:
 * this is the whole sender account's day, whoever sent through it.
 */
export async function readSenderUsage(
  key: SenderQuotaKey,
  limit: number,
  db: Db = prisma,
): Promise<{ used: number; accepted: number; limit: number }> {
  const row = await db.senderAccountDayUsage.findUnique({
    where: {
      workspaceId_senderAccountId_day: {
        workspaceId: key.workspaceId,
        senderAccountId: key.senderAccountId,
        day: key.day,
      },
    },
    select: { count: true },
  })
  const used = row?.count ?? 0
  // `accepted` is kept for the existing UI contract. The single counter
  // includes in-flight and uncertain sends, which is the conservative
  // reading: they may all have been accepted.
  return { used, accepted: used, limit }
}
