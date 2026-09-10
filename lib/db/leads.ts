import { principalBrandAccessWithin } from '@/lib/server/brandAccess'
import { prisma } from './client'
import { normalizeLeadEmail } from '@/lib/server/leadEmail'
import { createActivity } from './activity'
import type { CreateLeadInput, UpdateLeadInput } from './types'
import type { Stage } from '@prisma/client'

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
    // Normalization happens here so every caller — API, import, seed — stores
    // the same canonical form the per-owner unique index is built on.
    return await prisma.$transaction(async tx => {
      if (!await principalBrandAccessWithin(tx, data.ownerId, data.workspaceId, data.brandId)) return null
      return tx.lead.create({
      data: { ...data, normalizedEmail: normalizeLeadEmail(data.email) },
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
    // Changing the address must move the normalized form with it, or the
    // duplicate rule would compare against a stale value.
    return await prisma.lead.update({
      where: { id },
      data: data.email ? { ...data, normalizedEmail: normalizeLeadEmail(data.email) } : data,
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

export async function unsubscribeLead(id: string) {
  try {
    return await prisma.lead.update({
      where: { id },
      data: { unsubscribed: true, unsubscribedAt: new Date() },
    })
  } catch (error) {
    console.error('[leads:unsubscribeLead]', error)
    return null
  }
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
    const lead = await prisma.lead.findUnique({ where: { id }, select: { stage: true } })
    if (!lead) return null
    const shouldUpgradeStage = (STAGE_ORDER[lead.stage] ?? 0) < STAGE_ORDER['REPLIED']!
    return await prisma.lead.update({
      where: { id },
      data: {
        repliedAt: new Date(),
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
