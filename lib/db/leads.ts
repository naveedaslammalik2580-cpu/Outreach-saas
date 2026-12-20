import { principalBrandAccessWithin } from '@/lib/server/brandAccess'
import { DatabaseUnavailableError, isDatabaseUnavailable } from './availability'
import { settleBatchCompletion } from '@/lib/server/batches'
import { prisma } from './client'
import { normalizeLeadEmail } from '@/lib/server/leadEmail'
import { createActivity } from './activity'
import type { CreateLeadInput, UpdateLeadInput } from './types'
import type { Prisma, Stage } from '@prisma/client'
import { stripC0Controls } from '@/lib/security/sanitiser'

export async function getLeadById(id: string) {
  try {
    return await prisma.lead.findUnique({
      where: { id },
      include: {
        owner: { select: { name: true, email: true } },
        _count: { select: { emailLogs: true, followUps: true } },
      },
    })
  } catch (error) {
    console.error('[leads:getLeadById]', error)
    return null
  }
}

// H-07: all list functions cap at `take` rows (default 500) to prevent loading
// the entire leads table when a workspace has tens of thousands of records.
// Callers that need full iteration should switch to getLeadsPage() instead.

export async function getLeadsByOwner(ownerId: string, take = 500, skip = 0) {
  try {
    return await prisma.lead.findMany({
      where: { ownerId },
      include: { _count: { select: { emailLogs: true } } },
      orderBy: { createdAt: 'desc' },
      take,
      skip,
    })
  } catch (error) {
    console.error('[leads:getLeadsByOwner]', error)
    return null
  }
}

export async function getLeadsByWorkspace(workspaceId: string, take = 500, skip = 0) {
  try {
    return await prisma.lead.findMany({
      where: { workspaceId },
      include: { owner: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
      take,
      skip,
    })
  } catch (error) {
    console.error('[leads:getLeadsByWorkspace]', error)
    return null
  }
}

/**
 * Thrown when the owner already holds this address.
 *
 * Distinguished from a generic failure so routes can answer 409 rather than a
 * misleading 500 — the caller can act on a duplicate, not on "something broke".
 */
export class DuplicateLeadError extends Error {
  constructor() {
    super('You already have a lead with this email address.')
    this.name = 'DuplicateLeadError'
  }
}

export async function createLead(data: CreateLeadInput) {
  try {
    const cleanData = {
      ...data,
      firstName: stripC0Controls(data.firstName),
      lastName: stripC0Controls(data.lastName),
      email: stripC0Controls(data.email),
      company: stripC0Controls(data.company),
      ...(data.phone !== undefined ? { phone: stripC0Controls(data.phone) } : {}),
      ...(data.linkedinUrl !== undefined ? { linkedinUrl: stripC0Controls(data.linkedinUrl) } : {}),
      ...(data.notes !== undefined ? { notes: stripC0Controls(data.notes) } : {}),
      ...(data.country !== undefined ? { country: stripC0Controls(data.country) } : {}),
      ...(data.channelUrl !== undefined ? { channelUrl: stripC0Controls(data.channelUrl) } : {}),
    }
    // Normalization happens here so every caller — API, import, seed — stores
    // the same canonical form the per-owner unique index is built on.
    return await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      if (!await principalBrandAccessWithin(tx, data.ownerId, data.workspaceId, data.brandId)) return null
      return tx.lead.create({
        data: { ...cleanData, normalizedEmail: normalizeLeadEmail(cleanData.email) },
      })
    })
  } catch (error) {
    if (isUniqueViolation(error)) throw new DuplicateLeadError()
    console.error('[leads:createLead]', error)
    return null
  }
}

export async function updateLead(id: string, data: UpdateLeadInput) {
  try {
    const cleanData = {
      ...data,
      ...(data.firstName !== undefined ? { firstName: stripC0Controls(data.firstName) } : {}),
      ...(data.lastName !== undefined ? { lastName: stripC0Controls(data.lastName) } : {}),
      ...(data.email !== undefined ? { email: stripC0Controls(data.email) } : {}),
      ...(data.company !== undefined ? { company: stripC0Controls(data.company) } : {}),
      ...(data.phone !== undefined && data.phone !== null ? { phone: stripC0Controls(data.phone) } : {}),
      ...(data.linkedinUrl !== undefined ? { linkedinUrl: stripC0Controls(data.linkedinUrl) } : {}),
      ...(data.notes !== undefined ? { notes: stripC0Controls(data.notes) } : {}),
      ...(data.country !== undefined ? { country: stripC0Controls(data.country) } : {}),
      ...(data.channelUrl !== undefined ? { channelUrl: stripC0Controls(data.channelUrl) } : {}),
    }
    // Changing the address must move the normalized form with it, or the
    // duplicate rule would compare against a stale value.
    return await prisma.lead.update({
      where: { id },
      data: cleanData.email !== undefined
        ? { ...cleanData, normalizedEmail: normalizeLeadEmail(cleanData.email) }
        : cleanData,
    })
  } catch (error) {
    if (isUniqueViolation(error)) throw new DuplicateLeadError()
    console.error('[leads:updateLead]', error)
    return null
  }
}

/** Prisma's unique-constraint failure code. */
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  )
}

export async function updateLeadStage(id: string, stage: Stage) {
  try {
    const lead = await prisma.lead.update({
      where: { id },
      data: { stage },
    })

    await createActivity({
      action: 'lead_stage_updated',
      description: `Lead moved to ${stage}`,
      userId: lead.ownerId,
      workspaceId: lead.workspaceId,
      leadId: id,
    })

    return lead
  } catch (error) {
    console.error('[leads:updateLeadStage]', error)
    return null
  }
}

export async function deleteLead(id: string) {
  try {
    return await prisma.lead.delete({ where: { id } })
  } catch (error) {
    console.error('[leads:deleteLead]', error)
    return null
  }
}

export async function searchLeads(workspaceId: string, query: string, take = 100, skip = 0) {
  try {
    return await prisma.lead.findMany({
      where: {
        workspaceId,
        OR: [
          { firstName: { contains: query, mode: 'insensitive' } },
          { lastName: { contains: query, mode: 'insensitive' } },
          { email: { contains: query, mode: 'insensitive' } },
          { company: { contains: query, mode: 'insensitive' } },
        ],
      },
      orderBy: { createdAt: 'desc' },
      take,
      skip,
    })
  } catch (error) {
    console.error('[leads:searchLeads]', error)
    return null
  }
}

export async function getLeadsByStage(workspaceId: string, stage: Stage, take = 500, skip = 0) {
  try {
    return await prisma.lead.findMany({
      where: { workspaceId, stage },
      orderBy: { createdAt: 'desc' },
      take,
      skip,
    })
  } catch (error) {
    console.error('[leads:getLeadsByStage]', error)
    return null
  }
}

/**
 * Unsubscribes an address from the whole workspace, not just one lead row.
 *
 * The same address can be a lead of several owners and brands in one
 * workspace, and the privacy page promises an immediate, permanent,
 * workspace-scoped stop. So, in one transaction:
 *
 *   - an `EmailSuppression` row for (workspace, address) — the record every
 *     send path checks, so no owner or brand can mail this address again;
 *   - every matching lead in the workspace flagged `unsubscribed`;
 *   - pending sequence steps skipped, pending **and claimed** send work
 *     cancelled (a claimed item whose worker has not reached the send-time
 *     lead check is stopped here; one already inside the provider call
 *     cannot be recalled, and the worker's own re-check of the lead and
 *     suppression list covers everything short of that), standalone
 *     follow-ups closed, and pending campaign enrolments marked
 *     UNSUBSCRIBED — the same stop `stopSequencesForLead` performs for a
 *     reply, applied to every matching lead at once;
 *   - a LEAD_UNSUBSCRIBED notification for each affected owner and every
 *     workspace admin, deduped per recipient.
 *
 * Idempotent: a repeat call (one-click POST retries, a second click, the
 * manual button after the link) re-asserts the same state and creates no
 * duplicate suppression or notification. Returns the lead the caller named,
 * or null when it does not exist. A database failure throws, so callers
 * never report an unsubscribe that was not recorded.
 */
export async function unsubscribeLead(id: string) {
  const primary = await prisma.lead.findUnique({
    where: { id },
    select: {
      id: true,
      email: true,
      normalizedEmail: true,
      workspaceId: true,
      brandId: true,
    },
  })
  if (!primary) return null

  const normalizedEmail = primary.normalizedEmail || normalizeLeadEmail(primary.email)
  const now = new Date()

  const { lead, batchIds } = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    // Workspace-wide suppression. An existing row (bounce, complaint, manual)
    // already blocks the address, so it is left as the record of why.
    await tx.emailSuppression.upsert({
      where: { workspaceId_email: { workspaceId: primary.workspaceId, email: normalizedEmail } },
      update: {},
      create: {
        workspaceId: primary.workspaceId,
        email: normalizedEmail,
        reason: 'unsubscribe',
        sourceBrandId: primary.brandId,
      },
    })

    const matching = await tx.lead.findMany({
      where: { workspaceId: primary.workspaceId, normalizedEmail },
      select: { id: true, ownerId: true, brandId: true },
    })
    const leadIds = matching.map((lead: { id: string }) => lead.id)

    // Flag every matching lead. The original unsubscribe time is kept on a
    // repeat call rather than overwritten.
    await tx.lead.updateMany({
      where: { id: { in: leadIds }, unsubscribed: false },
      data: { unsubscribed: true, unsubscribedAt: now },
    })
    await tx.lead.updateMany({
      where: { id: { in: leadIds }, unsubscribed: true, unsubscribedAt: null },
      data: { unsubscribedAt: now },
    })

    // Stop everything still queued for these leads. Sent history — steps,
    // enrolments and work already accepted by a provider — is untouched.
    const recipients = await tx.batchRecipient.findMany({
      where: { leadId: { in: leadIds } },
      select: { id: true, batchId: true },
    })
    if (recipients.length > 0) {
      const recipientIds = recipients.map((recipient: { id: string }) => recipient.id)
      await tx.batchRecipientStep.updateMany({
        where: { recipientId: { in: recipientIds }, state: 'PENDING' },
        data: { state: 'SKIPPED', stopReason: 'LEAD_UNSUBSCRIBED' },
      })
      await tx.batchRecipient.updateMany({
        where: { id: { in: recipientIds } },
        data: { stopReason: 'LEAD_UNSUBSCRIBED' },
      })
    }
    await tx.sendWorkItem.updateMany({
      where: {
        workspaceId: primary.workspaceId,
        leadId: { in: leadIds },
        state: { in: ['PENDING', 'CLAIMED'] },
      },
      data: {
        state: 'CANCELLED',
        lastError: 'LEAD_UNSUBSCRIBED',
        claimedBy: null,
        leaseExpiresAt: null,
      },
    })
    await tx.followUp.updateMany({
      where: { leadId: { in: leadIds }, done: false },
      data: { done: true, completedAt: now },
    })
    await tx.campaignLead.updateMany({
      where: { leadId: { in: leadIds }, status: 'PENDING' },
      data: { status: 'UNSUBSCRIBED' },
    })

    // Notify each affected owner and every admin, once. `skipDuplicates`
    // against the (userId, dedupeKey) unique key is what makes a repeat
    // unsubscribe silent instead of a second round of notifications, and it
    // keeps the writes inside this transaction — a plain create that hit
    // the unique key would abort the whole stop.
    const admins = await tx.user.findMany({
      where: { workspaceId: primary.workspaceId, role: 'ADMIN' },
      select: { id: true },
    })
    const recipientsByUser = new Map<string, { brandId: string | null; href: string }>()
    for (const lead of matching) {
      if (!recipientsByUser.has(lead.ownerId)) {
        recipientsByUser.set(lead.ownerId, { brandId: lead.brandId, href: `/leads/${lead.id}` })
      }
    }
    for (const admin of admins) {
      if (!recipientsByUser.has(admin.id)) {
        recipientsByUser.set(admin.id, { brandId: null, href: `/leads/${primary.id}` })
      }
    }
    await tx.notification.createMany({
      data: [...recipientsByUser.entries()].map(([userId, target]) => ({
        workspaceId: primary.workspaceId,
        brandId: target.brandId,
        userId,
        type: 'LEAD_UNSUBSCRIBED',
        severity: 'WARNING',
        title: 'Lead unsubscribed',
        message:
          `${normalizedEmail} unsubscribed. The address is suppressed for the whole ` +
          'workspace and pending sequences, follow-ups and campaign sends to it have been stopped.',
        href: target.href,
        dedupeKey: `unsubscribed:${primary.workspaceId}:${normalizedEmail}`,
      })),
      skipDuplicates: true,
    })

    const lead = await tx.lead.findUnique({ where: { id: primary.id } })
    return { lead, batchIds: [...new Set(recipients.map((recipient: { batchId: string }) => recipient.batchId))] }
  })

  // A batch whose last pending steps were just skipped is finished. This is
  // outside the transaction because it raises its own completion
  // notification; if it fails, the stop above still stands and a repeat
  // unsubscribe re-runs it.
  for (const batchId of batchIds) {
    try {
      await settleBatchCompletion(batchId)
    } catch (error) {
      console.error('[leads:unsubscribeLead] batch completion check failed', error)
    }
  }

  return lead
}

/**
 * `brandIds` is the caller's *already-authorized* set, produced by
 * `listAccessibleBrandIds`. It is applied as `brandId: { in: … }`, so an empty
 * array matches nothing — which is the correct result for a member with no
 * brand assignments, and is why it is passed explicitly rather than defaulted.
 */
export async function getLeadsPage(
  workspaceId: string,
  brandIds: string[],
  skip: number,
  take: number,
  search?: string,
  stage?: Stage,
  ownerId?: string,
) {
  try {
    const where = {
      workspaceId,
      brandId: { in: brandIds },
      ...(ownerId && { ownerId }),
      ...(stage && { stage }),
      ...(search && {
        OR: [
          { firstName: { contains: search, mode: 'insensitive' as const } },
          { lastName: { contains: search, mode: 'insensitive' as const } },
          { email: { contains: search, mode: 'insensitive' as const } },
          { company: { contains: search, mode: 'insensitive' as const } },
        ],
      }),
    }
    const [items, total] = await Promise.all([
      prisma.lead.findMany({
        where,
        skip,
        take,
        include: {
          owner: { select: { name: true } },
          brand: { select: { id: true, name: true, slug: true, status: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.lead.count({ where }),
    ])
    return { items, total }
  } catch (error) {
    console.error('[leads:getLeadsPage]', error)
    return null
  }
}

// Stage order for "do not downgrade" logic
const STAGE_ORDER: Record<string, number> = {
  NEW: 0, CONTACTED: 1, REPLIED: 2, MEETING: 3, CLOSED: 4,
}

export async function markLeadReplied(id: string) {
  try {
    const lead = await prisma.lead.findUnique({ where: { id }, select: { stage: true, repliedAt: true } })
    if (!lead) return null
    const shouldUpgradeStage = (STAGE_ORDER[lead.stage] ?? 0) < STAGE_ORDER['REPLIED']!
    return await prisma.lead.update({
      where: { id },
      data: {
        // First reply wins; later marks must not move repliedAt.
        ...(lead.repliedAt ? {} : { repliedAt: new Date() }),
        replyHandled: false,
        ...(shouldUpgradeStage && { stage: 'REPLIED' as const }),
      },
    })
  } catch (error) {
    console.error('[leads:markLeadReplied]', error)
    return null
  }
}

export async function markLeadHandled(id: string) {
  try {
    return await prisma.lead.update({
      where: { id },
      data: { replyHandled: true },
    })
  } catch (error) {
    console.error('[leads:markLeadHandled]', error)
    return null
  }
}

export async function getRepliesPage(
  workspaceId: string,
  brandIds: string[],
  ownerId: string | null,
  skip: number,
  take: number,
  handled = false,
) {
  try {
    const where = {
      workspaceId,
      brandId: { in: brandIds },
      repliedAt: { not: null },
      replyHandled: handled,
      ...(ownerId && { ownerId }),
    }
    const [items, total] = await Promise.all([
      prisma.lead.findMany({
        where,
        skip,
        take,
        orderBy: { repliedAt: 'desc' },
        include: {
          owner: { select: { name: true } },
          brand: { select: { id: true, name: true } },
        },
      }),
      prisma.lead.count({ where }),
    ])
    return { items, total }
  } catch (error) {
    console.error('[leads:getRepliesPage]', error)
    if (isDatabaseUnavailable(error)) throw new DatabaseUnavailableError()
    return null
  }
}

export async function getUnhandledReplyCount(
  workspaceId: string,
  brandIds: string[],
  ownerId: string | null,
): Promise<number> {
  try {
    return await prisma.lead.count({
      where: {
        workspaceId,
        brandId: { in: brandIds },
        repliedAt: { not: null },
        replyHandled: false,
        ...(ownerId && { ownerId }),
      },
    })
  } catch {
    return 0
  }
}

export async function getLeadsForCampaign(campaignId: string) {
  try {
    return await prisma.campaignLead.findMany({
      where: { campaignId },
      include: { lead: true },
    })
  } catch (error) {
    console.error('[leads:getLeadsForCampaign]', error)
    return null
  }
}
