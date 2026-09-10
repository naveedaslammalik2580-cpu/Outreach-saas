import { prisma } from './client'
import { Stage } from '@prisma/client'
import type { UserMetrics, AdminMetrics } from './types'

export async function getUserMetrics(userId: string, workspaceId: string, brandIds: string[]): Promise<UserMetrics> {
  const totalLeads = await prisma.lead.count({ where: { ownerId: userId, workspaceId, brandId: { in: brandIds } } })
  const totalEmailsSent = await prisma.emailLog.count({ where: { workspaceId, brandId: { in: brandIds }, sentById: userId, status: { not: 'FAILED' } } })

  const opened = await prisma.emailLog.count({
    where: { workspaceId, brandId: { in: brandIds }, sentById: userId, openedAt: { not: null } },
  })
  const replied = await prisma.emailLog.count({
    where: { workspaceId, brandId: { in: brandIds }, sentById: userId, repliedAt: { not: null } },
  })
  const clicked = await prisma.emailLog.count({
    where: { workspaceId, brandId: { in: brandIds }, sentById: userId, clickedAt: { not: null } },
  })

  const openRate = totalEmailsSent > 0 ? (opened / totalEmailsSent) * 100 : 0
  const replyRate = totalEmailsSent > 0 ? (replied / totalEmailsSent) * 100 : 0
  const clickRate = totalEmailsSent > 0 ? (clicked / totalEmailsSent) * 100 : 0

  const stageGroups = await prisma.lead.groupBy({
    by: ['stage'],
    where: { ownerId: userId, workspaceId, brandId: { in: brandIds } },
    _count: { _all: true },
  })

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

  const now = new Date()

  const followUpsDue = await prisma.followUp.count({
    where: { brandId: { in: brandIds }, userId, done: false, scheduledAt: { lte: now } },
  })

  const followUpsOverdue = await prisma.followUp.count({
    where: { brandId: { in: brandIds }, userId, done: false, scheduledAt: { lt: now } },
  })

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

export async function getAdminMetrics(workspaceId: string, brandIds: string[]): Promise<AdminMetrics> {
  const totalLeads = await prisma.lead.count({ where: { workspaceId, brandId: { in: brandIds } } })
  const totalUsers = await prisma.user.count({ where: { workspaceId } })
  const totalEmailsSent = await prisma.emailLog.count({
    where: { workspaceId, brandId: { in: brandIds }, status: { not: 'FAILED' } },
  })

  const opened = await prisma.emailLog.count({
    where: { workspaceId, brandId: { in: brandIds }, openedAt: { not: null } },
  })
  const replied = await prisma.emailLog.count({
    where: { workspaceId, brandId: { in: brandIds }, repliedAt: { not: null } },
  })
  const clicked = await prisma.emailLog.count({
    where: { workspaceId, brandId: { in: brandIds }, clickedAt: { not: null } },
  })
  const bounced = await prisma.emailLog.count({
    where: { workspaceId, brandId: { in: brandIds }, bouncedAt: { not: null } },
  })

  const openRate = totalEmailsSent > 0 ? (opened / totalEmailsSent) * 100 : 0
  const replyRate = totalEmailsSent > 0 ? (replied / totalEmailsSent) * 100 : 0
  const clickRate = totalEmailsSent > 0 ? (clicked / totalEmailsSent) * 100 : 0
  const bounceRate = totalEmailsSent > 0 ? (bounced / totalEmailsSent) * 100 : 0

  const now = new Date()
  const followUpsDue = await prisma.followUp.count({
    where: { lead: { workspaceId }, brandId: { in: brandIds }, done: false, scheduledAt: { lte: now } },
  })
  const followUpsOverdue = await prisma.followUp.count({
    where: { lead: { workspaceId }, brandId: { in: brandIds }, done: false, scheduledAt: { lt: new Date(now.setHours(0, 0, 0, 0)) } },
  })

  const stageGroups = await prisma.lead.groupBy({
    by: ['stage'],
    where: { workspaceId, brandId: { in: brandIds } },
    _count: { _all: true },
  })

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

  const users = await prisma.user.findMany({
    where: { workspaceId },
    select: {
      id: true,
      name: true,
      _count: { select: { emailLogs: { where: { brandId: { in: brandIds } } } } },
    },
  })

  let topPerformer: { userId: string; name: string; emailCount: number } | null = null
  for (const u of users) {
    if (!topPerformer || u._count.emailLogs > topPerformer.emailCount) {
      topPerformer = { userId: u.id, name: u.name, emailCount: u._count.emailLogs }
    }
  }
  if (topPerformer && topPerformer.emailCount === 0) topPerformer = null

  const campaigns = await prisma.campaign.findMany({
    where: { workspaceId, brandId: { in: brandIds } },
    select: { id: true, name: true, _count: { select: { emailLogs: { where: { brandId: { in: brandIds } } } } } },
  })

  const campaignStats = await Promise.all(
    campaigns.map(async (campaign) => {
      const [openedCount, repliedCount, bouncedCount] = await Promise.all([
        prisma.emailLog.count({ where: { campaignId: campaign.id, openedAt: { not: null } } }),
        prisma.emailLog.count({ where: { campaignId: campaign.id, repliedAt: { not: null } } }),
        prisma.emailLog.count({ where: { campaignId: campaign.id, bouncedAt: { not: null } } }),
      ])
      return {
        campaignId: campaign.id,
        name: campaign.name,
        sent: campaign._count.emailLogs,
        opened: openedCount,
        replied: repliedCount,
        bounced: bouncedCount,
      }
    }),
  )

  const senderAccounts = await prisma.senderAccount.findMany({
    where: { workspaceId, brandId: { in: brandIds } },
    select: {
      id: true,
      email: true,
      warmupStatus: true,
      dailySent: true,
      dailyLimit: true,
    },
  })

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
