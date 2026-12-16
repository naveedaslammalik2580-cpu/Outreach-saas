/**
 * Per-user performance metrics.
 *
 * Two counts that are easy to conflate are kept apart throughout:
 *
 *   - **emails accepted** — how many messages the provider took. A sequence of
 *     three steps to one lead is three.
 *   - **unique leads contacted** — how many distinct people were emailed. The
 *     same sequence is one.
 *
 * The documented reply rate is:
 *
 *     unique contacted leads that replied / unique leads contacted
 *
 * Both sides use the same cohort, so a lead that received four emails and
 * replied once counts as one reply out of one contacted lead — not one reply
 * out of four emails. Total reply *messages* is reported separately and never
 * used as the numerator.
 *
 * Repeated webhook events cannot inflate anything here: opened/replied/bounced
 * are derived from distinct EmailLog rows and distinct lead ids, not from an
 * event counter.
 */
import { EmailSource, SendOutcome } from '@prisma/client'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/db/client'
import type { MyPerformance, UserPerformance } from '@/lib/workflow/types'

export interface PerformanceFilters {
  brandIds?: string[]
  from?: Date | null
  to?: Date | null
  campaignId?: string | null
  batchId?: string | null
}

/**
 * The shared response row, so the server and the Performance tab cannot drift
 * apart again. Field documentation lives on `UserPerformance`.
 */
export type UserPerformanceRow = UserPerformance

function emailWhere(
  workspaceId: string,
  userId: string,
  filters: PerformanceFilters,
): Prisma.EmailLogWhereInput {
  return {
    workspaceId,
    ...(filters.brandIds ? { brandId: { in: filters.brandIds } } : {}),
    sentById: userId,
    // Account mail is not outreach and must not appear in outreach metrics.
    source: { not: EmailSource.TRANSACTIONAL },
    ...(filters.campaignId ? { campaignId: filters.campaignId } : {}),
    ...(filters.batchId ? { batchId: filters.batchId } : {}),
    ...(filters.from || filters.to
      ? {
          createdAt: {
            ...(filters.from ? { gte: filters.from } : {}),
            ...(filters.to ? { lte: filters.to } : {}),
          },
        }
      : {}),
  }
}

function mailboxStatusOf(statuses: string[]): string {
  if (statuses.includes('CONNECTED')) return 'CONNECTED'
  if (statuses.includes('EXPIRED')) return 'EXPIRED'
  return 'NOT_CONNECTED'
}

export async function performanceForUser(
  workspaceId: string,
  user: { id: string; name: string; email: string; role: string },
  filters: PerformanceFilters = {},
): Promise<UserPerformanceRow> {
  const brandScope = filters.brandIds ? { brandId: { in: filters.brandIds } } : {}
  const where = emailWhere(workspaceId, user.id, filters)
  const acceptedWhere: Prisma.EmailLogWhereInput = { ...where, outcome: SendOutcome.ACCEPTED }

  const [
    leadsOwned,
    emailsAttempted,
    emailsAccepted,
    contactedLeads,
    opened,
    bounced,
    failed,
    repliedLogs,
    pendingFollowUps,
    activeBatches,
    activeCampaigns,
    manualReplyRecords,
    providerRows,
    mailboxRows,
  ] = await Promise.all([
    prisma.lead.count({ where: { ...brandScope, workspaceId, ownerId: user.id } }),
    prisma.emailLog.count({ where }),
    prisma.emailLog.count({ where: acceptedWhere }),
    // Distinct leads is what makes "contacted" a people count, not a send count.
    prisma.emailLog.findMany({
      where: acceptedWhere,
      select: { leadId: true },
      distinct: ['leadId'],
    }),
    prisma.emailLog.count({ where: { ...acceptedWhere, openedAt: { not: null } } }),
    prisma.emailLog.count({ where: { ...acceptedWhere, bouncedAt: { not: null } } }),
    prisma.emailLog.count({ where: { ...where, outcome: SendOutcome.FAILED } }),
    prisma.emailLog.findMany({
      where: { ...acceptedWhere, repliedAt: { not: null } },
      select: { leadId: true },
    }),
    prisma.followUp.count({ where: { ...brandScope, userId: user.id, done: false } }),
    prisma.outreachBatch.count({
      where: {
        ...brandScope,
        workspaceId,
        ownerId: user.id,
        state: { in: ['APPROVED', 'SCHEDULED', 'SENDING'] },
      },
    }),
    prisma.campaign.count({ where: { ...brandScope, workspaceId, ownerId: user.id, status: 'ACTIVE' } }),
    prisma.leadReply.count({
      where: { ...brandScope, workspaceId, source: 'MANUAL', lead: { ownerId: user.id } },
    }),
    // Provider breakdown of accepted sends; Gmail rows count here exactly as
    // Brevo/Resend rows do, which is what keeps the admin totals honest.
    prisma.emailLog.groupBy({ by: ['provider'], where: acceptedWhere, _count: { _all: true } }),
    prisma.mailboxConnection.findMany({
      where: { workspaceId, ownerId: user.id },
      select: { status: true },
    }),
  ])

  const uniqueLeadsContacted = contactedLeads.length
  // Distinct leads, so several replies from one person count once.
  const leadsReplied = new Set(repliedLogs.map((r) => r.leadId)).size

  return {
    userId: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    leadsOwned,
    emailsAttempted,
    emailsAccepted,
    uniqueLeadsContacted,
    // "Delivered" is not separately tracked by both providers; accepted is the
    // strongest claim we can make without per-provider delivery events.
    delivered: emailsAccepted,
    opened,
    leadsReplied,
    replyMessages: repliedLogs.length,
    manualReplyRecords,
    // Zero denominator yields 0 rather than NaN.
    replyRate:
      uniqueLeadsContacted === 0
        ? 0
        : Math.round((leadsReplied / uniqueLeadsContacted) * 1000) / 10,
    bounced,
    failed,
    pendingFollowUps,
    activeBatches,
    activeCampaigns,
    gmailSent: providerRows.find((r: { provider: string | null }) => r.provider === 'gmail')?._count._all ?? 0,
    brevoSent: providerRows.find((r: { provider: string | null }) => r.provider === 'brevo')?._count._all ?? 0,
    resendSent: providerRows.find((r: { provider: string | null }) => r.provider === 'resend')?._count._all ?? 0,
    mailboxStatus: mailboxStatusOf(mailboxRows.map((r: { status: string }) => r.status)),
  }
}

/**
 * Rows the caller may see.
 *
 * A member always receives exactly their own row; asking for somebody else is
 * refused by the route rather than silently substituted here.
 */
export async function performanceForWorkspace(
  workspaceId: string,
  filters: PerformanceFilters = {},
  onlyUserId?: string,
): Promise<UserPerformanceRow[]> {
  const users = await prisma.user.findMany({
    where: { workspaceId, ...(onlyUserId ? { id: onlyUserId } : {}) },
    select: { id: true, name: true, email: true, role: true },
    orderBy: { name: 'asc' },
  })
  if (users.length === 0) return []
  // One user needs no grouping; the per-user path is exactly as cheap.
  if (users.length === 1) return [await performanceForUser(workspaceId, users[0]!, filters)]
  return performanceGrouped(workspaceId, users, filters)
}

/**
 * The same rows as calling `performanceForUser` once per user, from a fixed
 * number of grouped queries instead of twelve per user.
 *
 * The per-user version issued 12 queries for every member of the workspace, so
 * the team page cost grew linearly with team size (39 queries for three users).
 * Every figure here is the same `where` as `performanceForUser` with `sentById`
 * / `ownerId` / `userId` widened to the set of users and then grouped on, and a
 * parity test holds the two implementations to identical output.
 */
async function performanceGrouped(
  workspaceId: string,
  users: Array<{ id: string; name: string; email: string; role: string }>,
  filters: PerformanceFilters,
): Promise<UserPerformanceRow[]> {
  const ids = users.map((u) => u.id)
  const brandScope = filters.brandIds ? { brandId: { in: filters.brandIds } } : {}
  // `emailWhere` with the single sender replaced by the whole set.
  const where: Prisma.EmailLogWhereInput = { ...emailWhere(workspaceId, ids[0]!, filters), sentById: { in: ids } }
  const acceptedWhere: Prisma.EmailLogWhereInput = { ...where, outcome: SendOutcome.ACCEPTED }

  const countBy = async (
    run: () => Promise<Array<Record<string, unknown> & { _count: { _all: number } }>>,
    key: string,
  ): Promise<Map<string, number>> => {
    const rows = await run()
    return new Map(rows.map((r) => [String(r[key]), r._count._all]))
  }

  const [
    leadsOwned,
    emailsAttempted,
    emailsAccepted,
    contactedPairs,
    opened,
    bounced,
    failed,
    repliedLogs,
    pendingFollowUps,
    activeBatches,
    activeCampaigns,
    manualReplies,
    providerRows,
    mailboxRows,
  ] = await Promise.all([
    countBy(() => prisma.lead.groupBy({
      by: ['ownerId'], where: { ...brandScope, workspaceId, ownerId: { in: ids } }, _count: { _all: true },
    }) as never, 'ownerId'),
    countBy(() => prisma.emailLog.groupBy({ by: ['sentById'], where, _count: { _all: true } }) as never, 'sentById'),
    countBy(() => prisma.emailLog.groupBy({ by: ['sentById'], where: acceptedWhere, _count: { _all: true } }) as never, 'sentById'),
    // One row per (sender, lead): the number of rows per sender is the distinct-lead count.
    prisma.emailLog.groupBy({ by: ['sentById', 'leadId'], where: acceptedWhere, _count: { _all: true } }),
    countBy(() => prisma.emailLog.groupBy({
      by: ['sentById'], where: { ...acceptedWhere, openedAt: { not: null } }, _count: { _all: true },
    }) as never, 'sentById'),
    countBy(() => prisma.emailLog.groupBy({
      by: ['sentById'], where: { ...acceptedWhere, bouncedAt: { not: null } }, _count: { _all: true },
    }) as never, 'sentById'),
    countBy(() => prisma.emailLog.groupBy({
      by: ['sentById'], where: { ...where, outcome: SendOutcome.FAILED }, _count: { _all: true },
    }) as never, 'sentById'),
    prisma.emailLog.findMany({
      where: { ...acceptedWhere, repliedAt: { not: null } },
      select: { sentById: true, leadId: true },
    }),
    countBy(() => prisma.followUp.groupBy({
      by: ['userId'], where: { ...brandScope, userId: { in: ids }, done: false }, _count: { _all: true },
    }) as never, 'userId'),
    countBy(() => prisma.outreachBatch.groupBy({
      by: ['ownerId'],
      where: { ...brandScope, workspaceId, ownerId: { in: ids }, state: { in: ['APPROVED', 'SCHEDULED', 'SENDING'] } },
      _count: { _all: true },
    }) as never, 'ownerId'),
    countBy(() => prisma.campaign.groupBy({
      by: ['ownerId'], where: { ...brandScope, workspaceId, ownerId: { in: ids }, status: 'ACTIVE' }, _count: { _all: true },
    }) as never, 'ownerId'),
    prisma.leadReply.findMany({
      where: { ...brandScope, workspaceId, source: 'MANUAL', lead: { ownerId: { in: ids } } },
      select: { leadId: true },
    }),
    prisma.emailLog.groupBy({
      by: ['sentById', 'provider'], where: acceptedWhere, _count: { _all: true },
    }),
    prisma.mailboxConnection.findMany({
      where: { workspaceId, ownerId: { in: ids } },
      select: { ownerId: true, status: true },
    }),
  ])

  const contacted = new Map<string, number>()
  for (const row of contactedPairs) contacted.set(row.sentById, (contacted.get(row.sentById) ?? 0) + 1)

  const repliedLeads = new Map<string, Set<string>>()
  const replyMessages = new Map<string, number>()
  for (const row of repliedLogs) {
    if (!repliedLeads.has(row.sentById)) repliedLeads.set(row.sentById, new Set())
    repliedLeads.get(row.sentById)!.add(row.leadId)
    replyMessages.set(row.sentById, (replyMessages.get(row.sentById) ?? 0) + 1)
  }

  // Manual replies are attributed through the lead's owner, as in the per-user query.
  const manualByOwner = new Map<string, number>()
  if (manualReplies.length) {
    const owners = await prisma.lead.findMany({
      where: { id: { in: [...new Set(manualReplies.map((r) => r.leadId))] } },
      select: { id: true, ownerId: true },
    })
    const ownerOf = new Map(owners.map((l) => [l.id, l.ownerId]))
    for (const r of manualReplies) {
      const owner = ownerOf.get(r.leadId)
      if (owner) manualByOwner.set(owner, (manualByOwner.get(owner) ?? 0) + 1)
    }
  }

  return users.map((user) => {
    const uniqueLeadsContacted = contacted.get(user.id) ?? 0
    const leadsReplied = repliedLeads.get(user.id)?.size ?? 0
    const accepted = emailsAccepted.get(user.id) ?? 0
    return {
      userId: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      leadsOwned: leadsOwned.get(user.id) ?? 0,
      emailsAttempted: emailsAttempted.get(user.id) ?? 0,
      emailsAccepted: accepted,
      uniqueLeadsContacted,
      delivered: accepted,
      opened: opened.get(user.id) ?? 0,
      leadsReplied,
      replyMessages: replyMessages.get(user.id) ?? 0,
      manualReplyRecords: manualByOwner.get(user.id) ?? 0,
      replyRate: uniqueLeadsContacted === 0 ? 0 : Math.round((leadsReplied / uniqueLeadsContacted) * 1000) / 10,
      bounced: bounced.get(user.id) ?? 0,
      failed: failed.get(user.id) ?? 0,
      pendingFollowUps: pendingFollowUps.get(user.id) ?? 0,
      activeBatches: activeBatches.get(user.id) ?? 0,
      activeCampaigns: activeCampaigns.get(user.id) ?? 0,
      gmailSent: providerRows.find((r: { sentById: string; provider: string | null }) => r.sentById === user.id && r.provider === 'gmail')?._count._all ?? 0,
      brevoSent: providerRows.find((r: { sentById: string; provider: string | null }) => r.sentById === user.id && r.provider === 'brevo')?._count._all ?? 0,
      resendSent: providerRows.find((r: { sentById: string; provider: string | null }) => r.sentById === user.id && r.provider === 'resend')?._count._all ?? 0,
      mailboxStatus: mailboxStatusOf(
        mailboxRows.filter((r: { ownerId: string }) => r.ownerId === user.id).map((r: { status: string }) => r.status),
      ),
    }
  })
}

/**
 * The dashboard's "My Performance" figures for one user.
 *
 * Built on `performanceForUser`, so every count is defined exactly as in the
 * team Performance table, plus follow-up sends — accepted emails a sequence
 * sent after its first step. Rates use the table's conventions: the reply rate
 * is `replyRate` (distinct leads that replied over distinct leads contacted);
 * open and bounce rates are over provider-accepted emails, as on the
 * workspace dashboard.
 */
const rateOf = (part: number, whole: number): number =>
  whole === 0 ? 0 : Math.round((part / whole) * 1000) / 10

export async function myPerformance(
  workspaceId: string,
  user: { id: string; name: string; email: string; role: string },
  filters: PerformanceFilters = {},
): Promise<MyPerformance> {
  const [row, followUpsSent] = await Promise.all([
    performanceForUser(workspaceId, user, filters),
    prisma.emailLog.count({
      where: {
        ...emailWhere(workspaceId, user.id, filters),
        source: EmailSource.SEQUENCE_FOLLOWUP,
        outcome: SendOutcome.ACCEPTED,
      },
    }),
  ])
  return {
    emailsSent: row.emailsAccepted,
    opened: row.opened,
    openRate: rateOf(row.opened, row.emailsAccepted),
    replied: row.leadsReplied,
    replyRate: row.replyRate,
    followUpsSent,
    bounced: row.bounced,
    bounceRate: rateOf(row.bounced, row.emailsAccepted),
  }
}
