/**
 * Sender-day capacity: reservation, commit and release.
 *
 * The ten-successful-email threshold is shared by every kind of outreach —
 * automated sequence steps, one-off manual messages and retries all consume the
 * same allowance. The key is workspace + user + sender + **workspace-local**
 * calendar day, so the reset happens at local midnight rather than UTC.
 *
 * Capacity is taken *before* the provider is called and only converted to an
 * accepted send afterwards. That ordering is what stops two concurrent workers
 * from both passing a check and collectively exceeding the limit. A reservation
 * that never becomes an accepted send is released.
 *
 * Transactions here are deliberately short and never wrap a provider call.
 */
import type { Prisma, PrismaClient } from '@prisma/client'
import { prisma } from '@/lib/db/client'
import { SENDER_DAILY_SUCCESS_THRESHOLD } from '@/lib/workflow/constants'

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

export interface QuotaKey {
  workspaceId: string
  userId: string
  senderAccountId: string
  day: string
}

export interface ReservationResult {
  ok: boolean
  /** reserved + accepted after the attempt, for messaging and UI. */
  used: number
  limit: number
  reason?: 'THRESHOLD_REACHED'
}

/**
 * Takes one unit of capacity if any remains.
 *
 * Implemented as a conditional update inside a short transaction: the row is
 * created if absent, then incremented only when `reserved + accepted` is still
 * below the threshold. Concurrent callers serialise on the unique key.
 */
export async function reserveSenderCapacity(
  key: QuotaKey,
  limit = SENDER_DAILY_SUCCESS_THRESHOLD,
  tx?: Prisma.TransactionClient,
): Promise<ReservationResult> {
  // Already inside a caller's transaction: join it rather than nesting.
  if (tx) return reserveWithin(tx, key, limit)
  // Otherwise open our own short transaction. A provider call never happens
  // inside it, so it stays contention-friendly.
  return prisma.$transaction((inner) => reserveWithin(inner, key, limit), { timeout: 5_000 })
}

async function reserveWithin(db: Db, key: QuotaKey, limit: number): Promise<ReservationResult> {
  const row = await db.senderDayUsage.upsert({
    where: {
      workspaceId_userId_senderAccountId_day: {
        workspaceId: key.workspaceId,
        userId: key.userId,
        senderAccountId: key.senderAccountId,
        day: key.day,
      },
    },
    create: { ...key, reserved: 0, accepted: 0 },
    update: {},
    select: { reserved: true, accepted: true },
  })

  const used = row.reserved + row.accepted
  if (used >= limit) {
    return { ok: false, used, limit, reason: 'THRESHOLD_REACHED' }
  }

  await db.senderDayUsage.update({
    where: {
      workspaceId_userId_senderAccountId_day: {
        workspaceId: key.workspaceId,
        userId: key.userId,
        senderAccountId: key.senderAccountId,
        day: key.day,
      },
    },
    data: { reserved: { increment: 1 } },
  })

  return { ok: true, used: used + 1, limit }
}

/**
 * Converts a reservation into an accepted send.
 *
 * `accepted` is never decremented anywhere: a bounce or complaint arriving
 * later does not refund a send the provider already took.
 */
export async function commitSenderCapacity(key: QuotaKey, db: Db = prisma): Promise<void> {
  await db.senderDayUsage.update({
    where: {
      workspaceId_userId_senderAccountId_day: {
        workspaceId: key.workspaceId,
        userId: key.userId,
        senderAccountId: key.senderAccountId,
        day: key.day,
      },
    },
    data: { reserved: { decrement: 1 }, accepted: { increment: 1 } },
  })
}

/**
 * Gives back capacity for an attempt the provider definitively rejected.
 *
 * Never called for an uncertain outcome: if the message may have been
 * accepted, the reservation stays taken until reconciliation resolves it.
 */
export async function releaseSenderCapacity(key: QuotaKey, db: Db = prisma): Promise<void> {
  await db.senderDayUsage.update({
    where: {
      workspaceId_userId_senderAccountId_day: {
        workspaceId: key.workspaceId,
        userId: key.userId,
        senderAccountId: key.senderAccountId,
        day: key.day,
      },
    },
    data: { reserved: { decrement: 1 } },
  })
}

/** Current usage without taking any capacity. */
export async function readSenderUsage(
  key: QuotaKey,
  db: Db = prisma,
): Promise<{ used: number; accepted: number; limit: number }> {
  const row = await db.senderDayUsage.findUnique({
    where: {
      workspaceId_userId_senderAccountId_day: {
        workspaceId: key.workspaceId,
        userId: key.userId,
        senderAccountId: key.senderAccountId,
        day: key.day,
      },
    },
    select: { reserved: true, accepted: true },
  })
  return {
    used: (row?.reserved ?? 0) + (row?.accepted ?? 0),
    accepted: row?.accepted ?? 0,
    limit: SENDER_DAILY_SUCCESS_THRESHOLD,
  }
}
