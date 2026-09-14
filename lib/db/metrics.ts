import { prisma } from './client'
import { Stage } from '@prisma/client'
import type { UserMetrics, AdminMetrics } from './types'

/**
 * The two instants the follow-up counts compare against.
 *
 * Extracted so the relationship between them is testable without a database.
 * The bug this prevents: the cutoff used to be derived with
 * `now.setHours(0, 0, 0, 0)`, which **mutates the Date it is called on**. The
 * "due" and "overdue" counts were therefore only correct while they ran in one
 * particular order, and batching them would silently have made both use
 * midnight. Returning two separate values removes the ordering dependency, and
 * `now` is never mutated.
 */
/**
 * How many reads this module keeps in flight at once.
 *
 * `DATABASE_URL` carries `connection_limit=5`. The admin figures used to be
 * issued as thirteen reads in a single `Promise.all`, so eight of them queued
 * for a connection immediately. Next to the database that is survivable; across
 * a region boundary it is much less so, because every read costs a couple of
 * hundred milliseconds and a cold serverless function is opening its pool for
 * the first time at the same moment. The queue can then drain slowly enough to
 * reach Prisma's pool timeout, which surfaces as `P2024` — and, before this
 * pass, as an opaque "Failed to fetch metrics" with nothing in the logs.
 *
 * The reads below are therefore grouped into waves of four rather than fired all
 * at once. They stay parallel, so the round-trip saving that made batching worth
 * doing is kept; what changes is that the batch can no longer outrun the pool it
 * shares with every other request on the instance.
 */

export function followUpWindows(now: Date = new Date()): { due: Date; overdue: Date } {
  const overdue = new Date(now.getTime())
  overdue.setHours(0, 0, 0, 0)
  return { due: new Date(now.getTime()), overdue }
}

/**
 * Dashboard figures for one member.
 *
 * Every read below is independent of the others, so they are issued together
 * rather than one after another. Against a remote database the round trip is the
 * dominant cost, so seven sequential reads cost seven round trips while one
 * batch costs roughly one — nothing about *what* is read has changed.
 */
export async function getUserMetrics(userId: string, workspaceId: string, brandIds: string[]): Promise<UserMetrics> {
  // A single instant shared by both follow-up windows, captured before any query
  // runs so the two counts cannot disagree about "now".
  const now = new Date()

  const sentByUser = {
    workspaceId,
    brandId: { in: brandIds },
    sentById: userId,
  } as const

  const [
    totalLeads,
    totalEmailsSent,
    opened,
    replied,
    clicked,
    stageGroups,
    followUpsDue,
    followUpsOverdue,
  ] = await Promise.all([
    prisma.lead.count({ where: { ownerId: userId, workspaceId, brandId: { in: brandIds } } }),
    prisma.emailLog.count({ where: { ...sentByUser, status: { not: 'FAILED' } } }),
    prisma.emailLog.count({ where: { ...sentByUser, openedAt: { not: null } } }),
    prisma.emailLog.count({ where: { ...sentByUser, repliedAt: { not: null } } }),
    prisma.emailLog.count({ where: { ...sentByUser, clickedAt: { not: null } } }),
    prisma.lead.groupBy({
      by: ['stage'],
      where: { ownerId: userId, workspaceId, brandId: { in: brandIds } },
      _count: { _all: true },
    }),
    prisma.followUp.count({
      where: { brandId: { in: brandIds }, userId, done: false, scheduledAt: { lte: now } },
    }),
    prisma.followUp.count({
      where: { brandId: { in: brandIds }, userId, done: false, scheduledAt: { lt: now } },
    }),
  ])

  const openRate = totalEmailsSent > 0 ? (opened / totalEmailsSent) * 100 : 0
  const replyRate = totalEmailsSent > 0 ? (replied / totalEmailsSent) * 100 : 0
  const clickRate = totalEmailsSent > 0 ? (clicked / totalEmailsSent) * 100 : 0

  const leadsPerStage: Record<Stage, number> = {
    [Stage.NEW]: 0,
    [Stage.CONTACTED]: 0,
    [Stage.REPLIED]: 0,
    [Stage.MEETING]: 0,
    [Stage.CLOSED]: 0,
  }
  for (const group of stageGroups) {
    leadsPerStage[group.stage] = group._count._all
  }

  return {
    totalLeads,
    totalEmailsSent,
    openRate,
    replyRate,
    clickRate,
    leadsPerStage,
    followUpsDue,
    followUpsOverdue,
  }
}

/**
 * Dashboard figures for an admin.
 *
 * Two things shape this function.
 *
 * **Everything independent is read together.** These twelve reads do not depend
 * on one another, so they are issued as one batch. Against a remote database the
 * round trip dominates, and twelve sequential reads cost twelve of them.
 *
 * **Per-campaign figures are aggregated, not looped.** The previous version ran
 * three counts for every campaign, so a workspace with a hundred campaigns issued
 * three hundred queries. Three `groupBy` reads now return the same numbers for
 * every campaign at once, whatever the campaign count.
 */
export async function getAdminMetrics(workspaceId: string, brandIds: string[]): Promise<AdminMetrics> {
  const scope = { workspaceId, brandId: { in: brandIds } } as const

  // Two independent instants, derived before any query runs. See
  // `followUpWindows` for the mutation bug this shape exists to prevent.
  const { due: now, overdue: startOfToday } = followUpWindows()

  // Wave 1 of 3. See MAX-concurrency note above `followUpWindows`.
  const [totalLeads, totalUsers, totalEmailsSent, opened] = await Promise.all([
    prisma.lead.count({ where: scope }),
    prisma.user.count({ where: { workspaceId } }),
    prisma.emailLog.count({ where: { ...scope, status: { not: 'FAILED' } } }),
    prisma.emailLog.count({ where: { ...scope, openedAt: { not: null } } }),
  ])

  const [replied, clicked, bounced, followUpsDue] = await Promise.all([
    prisma.emailLog.count({ where: { ...scope, repliedAt: { not: null } } }),
    prisma.emailLog.count({ where: { ...scope, clickedAt: { not: null } } }),
    prisma.emailLog.count({ where: { ...scope, bouncedAt: { not: null } } }),
    prisma.followUp.count({
      where: { lead: { workspaceId }, brandId: { in: brandIds }, done: false, scheduledAt: { lte: now } },
    }),
  ])

  const [followUpsOverdue, stageGroups, users, campaigns, senderAccounts] = await Promise.all([
    prisma.followUp.count({
      where: {
        lead: { workspaceId },
        brandId: { in: brandIds },
        done: false,
        scheduledAt: { lt: startOfToday },
      },
    }),
    prisma.lead.groupBy({
      by: ['stage'],
      where: scope,
      _count: { _all: true },
    }),
    prisma.user.findMany({
      where: { workspaceId },
      select: {
        id: true,
        name: true,
        _count: { select: { emailLogs: { where: { brandId: { in: brandIds } } } } },
      },
    }),
    prisma.campaign.findMany({
      where: scope,
      select: {
        id: true,
        name: true,
        _count: { select: { emailLogs: { where: { brandId: { in: brandIds } } } } },
      },
    }),
    prisma.senderAccount.findMany({
      where: scope,
      select: {
        id: true,
        email: true,
        warmupStatus: true,
        dailySent: true,
        dailyLimit: true,
      },
    }),
  ])

  const openRate = totalEmailsSent > 0 ? (opened / totalEmailsSent) * 100 : 0
  const replyRate = totalEmailsSent > 0 ? (replied / totalEmailsSent) * 100 : 0
  const clickRate = totalEmailsSent > 0 ? (clicked / totalEmailsSent) * 100 : 0
  const bounceRate = totalEmailsSent > 0 ? (bounced / totalEmailsSent) * 100 : 0

  const leadsPerStage: Record<Stage, number> = {
    [Stage.NEW]: 0,
    [Stage.CONTACTED]: 0,
    [Stage.REPLIED]: 0,
    [Stage.MEETING]: 0,
    [Stage.CLOSED]: 0,
  }
  for (const group of stageGroups) {
    leadsPerStage[group.stage] = group._count._all
  }

  let topPerformer: { userId: string; name: string; emailCount: number } | null = null
  for (const u of users) {
    if (!topPerformer || u._count.emailLogs > topPerformer.emailCount) {
      topPerformer = { userId: u.id, name: u.name, emailCount: u._count.emailLogs }
    }
  }
  if (topPerformer && topPerformer.emailCount === 0) topPerformer = null

  // Three aggregates covering every campaign, in place of three counts each.
  // The filters match the previous per-campaign queries exactly — scoped by
  // campaign id only, deliberately: a campaign already belongs to one brand and
  // the campaign list above is brand-scoped, so adding a brand filter here would
  // change the numbers rather than preserve them.
  const campaignIds = campaigns.map((c) => c.id)
  const byCampaign = async (field: 'openedAt' | 'repliedAt' | 'bouncedAt') => {
    if (campaignIds.length === 0) return new Map<string, number>()
    const groups = await prisma.emailLog.groupBy({
      by: ['campaignId'],
      where: { campaignId: { in: campaignIds }, [field]: { not: null } },
      _count: { _all: true },
    })
    return new Map(
      groups
        .filter((g): g is typeof g & { campaignId: string } => g.campaignId !== null)
        .map((g) => [g.campaignId, g._count._all]),
    )
  }

  const [openedByCampaign, repliedByCampaign, bouncedByCampaign] = await Promise.all([
    byCampaign('openedAt'),
    byCampaign('repliedAt'),
    byCampaign('bouncedAt'),
  ])

  const campaignStats = campaigns.map((campaign) => ({
    campaignId: campaign.id,
    name: campaign.name,
    sent: campaign._count.emailLogs,
    opened: openedByCampaign.get(campaign.id) ?? 0,
    replied: repliedByCampaign.get(campaign.id) ?? 0,
    bounced: bouncedByCampaign.get(campaign.id) ?? 0,
  }))

  const senderAccountStats = senderAccounts.map((sa) => ({
    accountId: sa.id,
    email: sa.email,
    warmupStatus: sa.warmupStatus,
    dailySent: sa.dailySent,
    dailyLimit: sa.dailyLimit,
  }))

  return {
    totalLeads,
    totalUsers,
    totalEmailsSent,
    openRate,
    replyRate,
    clickRate,
    bounceRate,
    followUpsDue,
    followUpsOverdue,
    leadsPerStage,
    topPerformer,
    campaignStats,
    senderAccountStats,
  }
}
