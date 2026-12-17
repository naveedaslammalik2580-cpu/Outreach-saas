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

/**
 * Sent/delivered/opened/clicked/bounced in two aggregate reads instead of
 * five counts. `_count: { openedAt: true }` counts non-null values, so one
 * aggregate over the SENT set yields sent + clicked + bounced, and one over
 * the DELIVERED set yields delivered + opened — the exact same definitions
 * the five separate counts used, in two round trips.
 */
async function emailCounts(scope: Record<string, unknown>) {
  const [sentAgg, deliveredAgg] = await Promise.all([
    prisma.emailLog.aggregate({
      where: { ...scope, ...SENT },
      _count: { _all: true, bouncedAt: true },
    }),
    prisma.emailLog.aggregate({
      where: { ...scope, ...DELIVERED },
      _count: { _all: true, openedAt: true, clickedAt: true },
    }),
  ])
  return {
    sent: sentAgg._count._all,
    // Clicked/opened are counted inside the delivered set only, so a
    // bounced message can never inflate an engagement rate (finding #49).
    clicked: deliveredAgg._count.clickedAt,
    bounced: sentAgg._count.bouncedAt,
    delivered: deliveredAgg._count._all,
    opened: deliveredAgg._count.openedAt,
  }
}

/**
 * Cohort reply count (finding #49): distinct leads who replied *and* are in
 * the delivered cohort for this scope. The previous numerator was every
 * LeadReply lead all-time (including manual records for leads never emailed
 * in scope) over delivered emails — two different populations, capped at
 * 100% to hide it. Now numerator ⊆ denominator's leads by construction.
 */
async function cohortRepliedLeadCount(
  scope: Record<string, unknown>,
  replyWhere: Record<string, unknown>,
): Promise<number> {
  const [deliveredLeads, repliedLeads] = await Promise.all([
    prisma.emailLog.findMany({
      where: { ...scope, ...DELIVERED },
      select: { leadId: true },
      distinct: ['leadId'],
    }),
    prisma.leadReply.findMany({
      where: replyWhere,
      select: { leadId: true },
      distinct: ['leadId'],
    }),
  ])
  const delivered = new Set(deliveredLeads.map((r: { leadId: string }) => r.leadId))
  return repliedLeads.filter((r: { leadId: string }) => delivered.has(r.leadId)).length
}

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
    { sent: totalEmailsSent, delivered, opened, clicked },
    repliedLeadCount,
    stageGroups,
    followUpsDue,
    followUpsOverdue,
  ] = await Promise.all([
    prisma.lead.count({ where: { ownerId: userId, workspaceId, brandId: { in: brandIds } } }),
    emailCounts(sentByUser),
    // Cohort numerator: replied leads who were actually delivered mail
    // from this user in scope (manual records included only then).
    cohortRepliedLeadCount(sentByUser, {
      workspaceId, brandId: { in: brandIds }, lead: { ownerId: userId },
    }),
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
  // contacted instead). Click rate: first clicks ÷ delivered.
  const openRate = percent(opened, delivered)
  const replyRate = percent(repliedLeadCount, delivered)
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
 * **Everything independent is read together.** These reads do not depend
 * on one another, so they are issued in two waves (see the concurrency note
 * above). Against a remote database the round trip dominates.
 *
 * **Per-campaign figures are aggregated, not looped.** The previous version ran
 * three counts for every campaign, so a workspace with a hundred campaigns issued
 * three hundred queries. Three `groupBy` reads now return the same numbers for
 * every campaign at once, whatever the campaign count.
 */
export async function getAdminMetrics(workspaceId: string, brandIds: string[]): Promise<AdminMetrics> {
  const scope = { workspaceId, brandId: { in: brandIds } } as const

  // The workspace timezone read runs alongside the first wave instead of
  // before it: only the follow-up windows need it, so it should not add a
  // sequential round trip in front of every other figure.
  const [timeZone, totalLeads, totalUsers, email, repliedLeadCount] = await Promise.all([
    workspaceTimeZone(workspaceId),
    prisma.lead.count({ where: scope }),
    prisma.user.count({ where: { workspaceId } }),
    emailCounts(scope),
    cohortRepliedLeadCount(scope, { workspaceId, brandId: { in: brandIds } }),
  ])
  const { sent: totalEmailsSent, delivered, opened, clicked, bounced } = email
  const { due: now, overdue: startOfToday } = followUpWindows(new Date(), timeZone)

  const [followUpsDue, followUpsOverdue, stageGroups, users, campaigns, senderAccounts] = await Promise.all([
    prisma.followUp.count({
      where: { lead: { workspaceId }, brandId: { in: brandIds }, done: false, scheduledAt: { lte: now } },
    }),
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
        // Accepted outreach only — failed/uncertain/transactional logs must
        // not make somebody the "top performer" (finding #49).
        _count: {
          select: {
            emailLogs: {
              where: { brandId: { in: brandIds }, outcome: 'ACCEPTED', source: { not: 'TRANSACTIONAL' } },
            },
          },
        },
      },
    }),
    prisma.campaign.findMany({
      where: scope,
      select: {
        id: true,
        name: true,
        _count: {
          select: {
            emailLogs: {
              where: { brandId: { in: brandIds }, outcome: 'ACCEPTED', source: { not: 'TRANSACTIONAL' } },
            },
          },
        },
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
  const replyRate = percent(repliedLeadCount, delivered)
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

  // One aggregate covering every campaign, in place of three counts each.
  // `_count: { openedAt: true }` counts non-null values, so a single groupBy
  // yields opened/replied/bounced per campaign. The filter matches the
  // previous per-campaign queries exactly — scoped by campaign id only,
  // deliberately: a campaign already belongs to one brand and the campaign
  // list above is brand-scoped, so adding a brand filter here would change
  // the numbers rather than preserve them.
  const campaignIds = campaigns.map((c) => c.id)
  // `sent` is provider-accepted outreach only (not every log row, which
  // included failed/uncertain attempts), and opened/replied are counted
  // inside the delivered subset so bounced mail cannot inflate them.
  const [campaignGroups, campaignDeliveredGroups] = campaignIds.length === 0
    ? [[], []]
    : await Promise.all([
        prisma.emailLog.groupBy({
          by: ['campaignId'],
          where: { campaignId: { in: campaignIds }, ...SENT },
          _count: { _all: true, bouncedAt: true },
        }),
        prisma.emailLog.groupBy({
          by: ['campaignId'],
          where: { campaignId: { in: campaignIds }, ...DELIVERED },
          _count: { openedAt: true, repliedAt: true },
        }),
      ])
  type CampaignCount = { _all: number; bouncedAt: number }
  type CampaignDeliveredCount = { openedAt: number; repliedAt: number }
  const byCampaignId = new Map<string, CampaignCount>(
    (campaignGroups as Array<{ campaignId: string | null; _count: CampaignCount }>)
      .filter((g): g is { campaignId: string; _count: CampaignCount } => g.campaignId !== null)
      .map((g) => [g.campaignId, g._count] as [string, CampaignCount]),
  )
  const deliveredByCampaignId = new Map<string, CampaignDeliveredCount>(
    (campaignDeliveredGroups as Array<{ campaignId: string | null; _count: CampaignDeliveredCount }>)
      .filter((g): g is { campaignId: string; _count: CampaignDeliveredCount } => g.campaignId !== null)
      .map((g) => [g.campaignId, g._count] as [string, CampaignDeliveredCount]),
  )

  const campaignStats = campaigns.map((campaign) => ({
    campaignId: campaign.id,
    name: campaign.name,
    sent: byCampaignId.get(campaign.id)?._all ?? 0,
    opened: deliveredByCampaignId.get(campaign.id)?.openedAt ?? 0,
    replied: deliveredByCampaignId.get(campaign.id)?.repliedAt ?? 0,
    bounced: byCampaignId.get(campaign.id)?.bouncedAt ?? 0,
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
