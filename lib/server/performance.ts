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
import { deliveredCount } from './replyGuards'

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
    outcomeGroups,
    contactedLeads,
    repliedLogs,
    openedDelivered,
    clickedDelivered,
    pendingFollowUps,
    activeBatches,
    activeCampaigns,
    manualReplyRecords,
    providerRows,
    mailboxRows,
  ] = await Promise.all([
    prisma.lead.count({ where: { ...brandScope, workspaceId, ownerId: user.id } }),
    // Attempted/accepted/opened/bounced/failed from one grouped read:
    // `_count: { openedAt: true }` counts non-null values per outcome.
    prisma.emailLog.groupBy({
      by: ['outcome'], where, _count: { _all: true, openedAt: true, bouncedAt: true },
    }),
    // Distinct leads is what makes "contacted" a people count, not a send count.
    // Contacted/replied use the delivered cohort (accepted and not
    // bounced), so a lead whose only mail bounced is not "contacted" and
    // cannot inflate the reply rate (finding #49).
    prisma.emailLog.findMany({
      where: { ...acceptedWhere, bouncedAt: null },
      select: { leadId: true },
      distinct: ['leadId'],
    }),
    prisma.emailLog.findMany({
      where: { ...acceptedWhere, bouncedAt: null, repliedAt: { not: null } },
      select: { leadId: true },
    }),
    prisma.emailLog.count({
      where: { ...acceptedWhere, bouncedAt: null, openedAt: { not: null } },
    }),
    prisma.emailLog.count({
      where: { ...acceptedWhere, bouncedAt: null, clickedAt: { not: null } },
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

  type OutcomeGroup = { outcome: string; _count: { _all: number; openedAt: number; bouncedAt: number } }
  const groups = outcomeGroups as OutcomeGroup[]
  const acceptedGroup = groups.find((g) => g.outcome === SendOutcome.ACCEPTED)
  const emailsAttempted = groups.reduce((sum: number, g) => sum + g._count._all, 0)
  const emailsAccepted = acceptedGroup?._count._all ?? 0
  const opened = openedDelivered
  const bounced = acceptedGroup?._count.bouncedAt ?? 0
  const failed = groups.find((g) => g.outcome === SendOutcome.FAILED)?._count._all ?? 0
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
    // Delivered = accepted minus bounced (bounce events now recorded by
    // the email webhook); reporting all accepted mail as delivered
    // overstated it by exactly the bounce count (finding #49).
    delivered: deliveredCount(emailsAccepted, bounced),
    opened,
    clicked: clickedDelivered,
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
    outcomeGroups,
    contactedPairs,
    repliedLogs,
    openedDeliveredGroups,
    clickedDeliveredGroups,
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
    // Attempted/accepted/opened/bounced/failed per sender from one grouped
    // read, split by outcome; `_count` field counts are non-null counts.
    prisma.emailLog.groupBy({
      by: ['sentById', 'outcome'], where, _count: { _all: true, openedAt: true, bouncedAt: true },
    }),
    // One row per (sender, lead): the number of rows per sender is the distinct-lead count.
    prisma.emailLog.groupBy({
      by: ['sentById', 'leadId'],
      where: { ...acceptedWhere, bouncedAt: null },
      _count: { _all: true },
    }),
    prisma.emailLog.findMany({
      where: { ...acceptedWhere, bouncedAt: null, repliedAt: { not: null } },
      select: { sentById: true, leadId: true },
    }),
    prisma.emailLog.groupBy({
      by: ['sentById'],
      where: { ...acceptedWhere, bouncedAt: null, openedAt: { not: null } },
      _count: { _all: true },
    }),
    prisma.emailLog.groupBy({
      by: ['sentById'],
      where: { ...acceptedWhere, bouncedAt: null, clickedAt: { not: null } },
      _count: { _all: true },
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

  const openedDelivered = new Map<string, number>(
    openedDeliveredGroups.map((g) => [g.sentById, g._count._all] as [string, number]),
  )
  const clickedDelivered = new Map<string, number>(
    clickedDeliveredGroups.map((g: { sentById: string; _count: { _all: number } }) => [g.sentById, g._count._all] as [string, number]),
  )
  const emailsAttempted = new Map<string, number>()
  const emailsAccepted = new Map<string, number>()
  const opened = new Map<string, number>()
  const bounced = new Map<string, number>()
  const failed = new Map<string, number>()
  for (const g of outcomeGroups) {
    emailsAttempted.set(g.sentById, (emailsAttempted.get(g.sentById) ?? 0) + g._count._all)
    if (g.outcome === SendOutcome.ACCEPTED) {
      emailsAccepted.set(g.sentById, g._count._all)
      opened.set(g.sentById, openedDelivered.get(g.sentById) ?? 0)
      bounced.set(g.sentById, g._count.bouncedAt)
    }
    if (g.outcome === SendOutcome.FAILED) failed.set(g.sentById, g._count._all)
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
      delivered: deliveredCount(accepted, bounced.get(user.id) ?? 0),
      opened: opened.get(user.id) ?? 0,
      clicked: clickedDelivered.get(user.id) ?? 0,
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
 * open and click rates are over delivered emails and the bounce rate over
 * provider-accepted emails, as on the workspace dashboard.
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
    // Open rate is over delivered mail, matching the dashboard definition.
    openRate: rateOf(row.opened, row.delivered),
    clicked: row.clicked,
    clickRate: rateOf(row.clicked, row.delivered),
    replied: row.leadsReplied,
    replyRate: row.replyRate,
    followUpsSent,
    bounced: row.bounced,
    bounceRate: rateOf(row.bounced, row.emailsAccepted),
  }
}
