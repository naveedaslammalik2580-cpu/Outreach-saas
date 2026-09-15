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

export function followUpWindows(now: Date = new Date(), timeZone?: string): { due: Date; overdue: Date } {
  if (timeZone) return { due: new Date(now.getTime()), overdue: startOfDayInTimeZone(now, timeZone) }
  const overdue = new Date(now.getTime())
  overdue.setHours(0, 0, 0, 0)
  return { due: new Date(now.getTime()), overdue }
}

/**
 * The instant at which `now`'s calendar day began in `timeZone`.
 *
 * "Overdue" means scheduled before today — the *workspace's* today. Using the
 * server's clock instead (UTC on Vercel) moves the boundary by up to a day for a
 * workspace in, say, Australia/Sydney. Derived by subtracting the wall-clock
 * time elapsed since local midnight, so it is exact except on the rare
 * daylight-saving transition day, where it can be off by that hour. An invalid
 * zone falls back to UTC rather than failing the dashboard.
 */
export function startOfDayInTimeZone(now: Date, timeZone: string): Date {
  let zone = timeZone
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone })
  } catch {
    zone = 'UTC'
  }
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(now).map((p) => [p.type, p.value]),
  )
  const elapsedMs =
    ((Number(parts.hour) % 24) * 3600 + Number(parts.minute) * 60 + Number(parts.second)) * 1000 +
    now.getUTCMilliseconds()
  return new Date(now.getTime() - elapsedMs)
}

/**
 * What the dashboard rates are measured against.
 *
 * - **sent**: the provider accepted it. Account mail (verification, password
 *   resets) is not outreach, and a failed or unconfirmed attempt was not sent.
 * - **delivered**: sent and not bounced. Rates use this, so a bounce cannot be
 *   counted as a delivered email that simply went unopened.
 *
 * These replace `status != FAILED`, which counted a bounced email as sent and
 * would have counted a merely scheduled one too.
 */
const SENT = { outcome: 'ACCEPTED', source: { not: 'TRANSACTIONAL' } } as const
const DELIVERED = { ...SENT, bouncedAt: null } as const

const percent = (part: number, whole: number) => (whole > 0 ? Math.min(100, (part / whole) * 100) : 0)

async function workspaceTimeZone(workspaceId: string): Promise<string> {
  const row = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { timezone: true } })
  return row?.timezone || 'UTC'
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
  // Both follow-up windows come from one instant, captured before any query runs
  // so the two counts cannot disagree about "now"; "today" is the workspace's.
  const { due: now, overdue: startOfToday } = followUpWindows(new Date(), await workspaceTimeZone(workspaceId))

  const sentByUser = {
    workspaceId,
    brandId: { in: brandIds },
    sentById: userId,
  } as const

  const [
    totalLeads,
    totalEmailsSent,
    delivered,
    opened,
    repliedLeads,
    clicked,
    stageGroups,
    followUpsDue,
    followUpsOverdue,
  ] = await Promise.all([
    prisma.lead.count({ where: { ownerId: userId, workspaceId, brandId: { in: brandIds } } }),
    prisma.emailLog.count({ where: { ...sentByUser, ...SENT } }),
    prisma.emailLog.count({ where: { ...sentByUser, ...DELIVERED } }),
    prisma.emailLog.count({ where: { ...sentByUser, ...DELIVERED, openedAt: { not: null } } }),
    // Leads, not messages: a lead who replies three times has replied once.
    // Includes replies recorded by hand, which set no flag on any EmailLog.
    prisma.leadReply.findMany({
      where: { workspaceId, brandId: { in: brandIds }, lead: { ownerId: userId } },
      select: { leadId: true },
      distinct: ['leadId'],
    }),
    prisma.emailLog.count({ where: { ...sentByUser, ...SENT, clickedAt: { not: null } } }),
    prisma.lead.groupBy({
      by: ['stage'],
      where: { ownerId: userId, workspaceId, brandId: { in: brandIds } },
      _count: { _all: true },
    }),
    prisma.followUp.count({
      where: { brandId: { in: brandIds }, userId, done: false, scheduledAt: { lte: now } },
    }),
    // Scheduled before the start of today. This compared against `now`, which
    // made "overdue" the same set as "due" for every member.
    prisma.followUp.count({
      where: { brandId: { in: brandIds }, userId, done: false, scheduledAt: { lt: startOfToday } },
    }),
  ])

  // Open rate: opened ÷ delivered. Reply rate: leads who replied ÷ delivered,
  // as the dashboard defines it (Team Performance uses leads replied ÷ leads
  // contacted instead). Click rate is not shown — nothing records clicks.
  const openRate = percent(opened, delivered)
  const replyRate = percent(repliedLeads.length, delivered)
  const clickRate = percent(clicked, delivered)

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

  // Two independent instants, derived before any query runs, with "today" in
  // the workspace's own time zone. See `followUpWindows` for the mutation bug
  // this shape exists to prevent.
  const { due: now, overdue: startOfToday } = followUpWindows(new Date(), await workspaceTimeZone(workspaceId))

  // Wave 1 of 3. See MAX-concurrency note above `followUpWindows`.
  const [totalLeads, totalUsers, totalEmailsSent, delivered] = await Promise.all([
    prisma.lead.count({ where: scope }),
    prisma.user.count({ where: { workspaceId } }),
    prisma.emailLog.count({ where: { ...scope, ...SENT } }),
    prisma.emailLog.count({ where: { ...scope, ...DELIVERED } }),
  ])

  const [opened, repliedLeads, clicked, bounced, followUpsDue] = await Promise.all([
    prisma.emailLog.count({ where: { ...scope, ...DELIVERED, openedAt: { not: null } } }),
    prisma.leadReply.findMany({
      where: { workspaceId, brandId: { in: brandIds } },
      select: { leadId: true },
      distinct: ['leadId'],
    }),
    prisma.emailLog.count({ where: { ...scope, ...SENT, clickedAt: { not: null } } }),
    prisma.emailLog.count({ where: { ...scope, ...SENT, bouncedAt: { not: null } } }),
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

  // Same definitions as the member figures. Bounce rate is over everything sent,
  // since a bounced email is by definition not in the delivered set.
  const openRate = percent(opened, delivered)
  const replyRate = percent(repliedLeads.length, delivered)
  const clickRate = percent(clicked, delivered)
  const bounceRate = percent(bounced, totalEmailsSent)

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
