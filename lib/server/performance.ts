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

export interface PerformanceFilters {
  brandIds?: string[]
  from?: Date | null
  to?: Date | null
  campaignId?: string | null
  batchId?: string | null
}

export interface UserPerformanceRow {
  userId: string
  name: string
  email: string
  role: string
  leadsOwned: number
  /** Every send attempt, including ones the provider rejected. */
  emailsAttempted: number
  /** Provider-accepted messages. */
  emailsAccepted: number
  /** Distinct leads that received at least one accepted message. */
  uniqueLeadsContacted: number
  delivered: number
  opened: number
  /** Distinct contacted leads that replied. The reply-rate numerator. */
  leadsReplied: number
  /** Total provider-confirmed reply messages. Never the numerator. */
  replyMessages: number
  /** Replies a person logged by hand. Reported apart from confirmed replies. */
  manualReplyRecords: number
  replyRate: number
  bounced: number
  failed: number
  pendingFollowUps: number
  activeBatches: number
  activeCampaigns: number
}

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
  return Promise.all(users.map((u) => performanceForUser(workspaceId, u, filters)))
}
