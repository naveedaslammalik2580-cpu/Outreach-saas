/**
 * Daily send capacity: reservation, commit and release.
 *
 * Two counters govern every outreach send, and both must have room:
 *
 *   sender counter    one row per workspace + sender account + workspace-local
 *                     day, shared by EVERY user sending through that sender.
 *                     Its limit is `min(sender.dailyLimit, warmup ramp)` —
 *                     see `effectiveSenderDailyLimit`. The mailbox/provider
 *                     allowance belongs to the sender account, so it must not
 *                     multiply with the number of members using it. (The old
 *                     counter was keyed per user with a hard-coded 10/day, so
 *                     N members sharing one sender could send N x 10.)
 *   campaign counter  one row per workspace + campaign + day, limit
 *                     `campaign.dailyLimit`, present only for campaign sends.
 *
 * Capacity is taken *before* the provider is called. Each counter is a single
 * `count` incremented with a conditional update (`count < limit`) — one atomic
 * statement per row, the same pattern as the provider usage caps in
 * `lib/email/sendEmail.ts` — so concurrent reservations serialise on the row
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

export interface CampaignQuotaKey {
  workspaceId: string
  campaignId: string
  day: string
}

/** Everything one dispatch must fit inside, with the limit for each counter. */
export interface DispatchQuota {
  sender: SenderQuotaKey & { limit: number }
  campaign?: (CampaignQuotaKey & { limit: number }) | null
}

export interface ReservationResult {
  ok: boolean
  /** Which counter refused, when one did. */
  scope?: 'sender' | 'campaign'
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

/**
 * Takes one unit from both counters, or from neither.
 *
 * Sender first (the broader cap); if the campaign counter then refuses, the
 * sender unit is given back so no partial reservation is left behind. Throws
 * on a database failure — the caller must not send without a reservation.
 */
export async function reserveDispatchCapacity(
  quota: DispatchQuota,
  db: Db = prisma,
): Promise<ReservationResult> {
  const sender = await reserveSenderWithin(db, quota.sender, quota.sender.limit)
  if (!sender.ok) return { ...sender, scope: 'sender' }

  if (quota.campaign) {
    let campaign: ReservationResult
    try {
      campaign = await reserveCampaignWithin(db, quota.campaign, quota.campaign.limit)
    } catch (error) {
      await releaseSenderWithin(db, quota.sender).catch(() => undefined)
      throw error
    }
    if (!campaign.ok) {
      await releaseSenderWithin(db, quota.sender).catch(() => undefined)
      return { ...campaign, scope: 'campaign' }
    }
  }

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

async function reserveCampaignWithin(
  db: Db,
  key: CampaignQuotaKey,
  limit: number,
): Promise<ReservationResult> {
  if (limit <= 0) return { ok: false, used: 0, limit, reason: 'THRESHOLD_REACHED' }
  const { workspaceId, campaignId, day } = key
  try {
    await db.campaignDayUsage.create({ data: { workspaceId, campaignId, day, count: 0 } })
  } catch (error) {
    if (!isUniqueViolation(error)) throw error
  }
  const { count } = await db.campaignDayUsage.updateMany({
    where: { workspaceId, campaignId, day, count: { lt: limit } },
    data: { count: { increment: 1 } },
  })
  const row = await db.campaignDayUsage.findUnique({
    where: {
      workspaceId_campaignId_day: {
        workspaceId: key.workspaceId,
        campaignId: key.campaignId,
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
  if (quota.campaign) {
    const { workspaceId, campaignId, day } = quota.campaign
    await db.campaignDayUsage.updateMany({
      where: { workspaceId, campaignId, day, count: { gt: 0 } },
      data: { count: { decrement: 1 } },
    })
  }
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

/** Current campaign usage without taking any capacity. */
export async function readCampaignUsage(
  key: CampaignQuotaKey,
  limit: number,
  db: Db = prisma,
): Promise<{ used: number; limit: number }> {
  const row = await db.campaignDayUsage.findUnique({
    where: {
      workspaceId_campaignId_day: {
        workspaceId: key.workspaceId,
        campaignId: key.campaignId,
        day: key.day,
      },
    },
    select: { count: true },
  })
  return { used: row?.count ?? 0, limit }
}
