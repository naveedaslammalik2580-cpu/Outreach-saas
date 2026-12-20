import { assertBrandAccessWithin, principalBrandAccessWithin } from '@/lib/server/brandAccess'
import type { Actor } from '@/lib/server/authz'
import { lockSignatureBrand } from '@/lib/server/signatures'
import { TemplateSignatureError, validateTemplateSignatureWithin } from '@/lib/server/templateSignature'
import { prisma } from './client'
import { EmailStatus } from '@prisma/client'
import type { CreateTemplateInput, UpdateTemplateInput } from './types'
import { stripC0Controls } from '@/lib/security/sanitiser'

export async function getTemplateById(id: string) {
  try {
    return await prisma.emailTemplate.findUnique({ where: { id } })
  } catch (error) {
    console.error('[templates:getTemplateById]', error)
    return null
  }
}

export async function getTemplatesByOwner(ownerId: string) {
  try {
    return await prisma.emailTemplate.findMany({ where: { ownerId } })
  } catch (error) {
    console.error('[templates:getTemplatesByOwner]', error)
    return null
  }
}

export async function getTemplatesByWorkspace(workspaceId: string) {
  try {
    return await prisma.emailTemplate.findMany({ where: { workspaceId } })
  } catch (error) {
    console.error('[templates:getTemplatesByWorkspace]', error)
    return null
  }
}

/**
 * `brandIds` is the caller's *already-authorized* set, produced by
 * `listAccessibleBrandIds`. It is applied as `brandId: { in: … }`, so an empty
 * array matches nothing — which is the correct result for a member with no
 * brand assignments, and is why it is passed explicitly rather than defaulted.
 */
/** Email statuses that mean a message actually went out. */
const SENT_STATUSES = [
  EmailStatus.SENT,
  EmailStatus.OPENED,
  EmailStatus.CLICKED,
  EmailStatus.REPLIED,
  EmailStatus.BOUNCED,
]

/**
 * How many emails went out using each template.
 *
 * `EmailLog` carries no template id. A template reaches an email through a
 * campaign (`Campaign.templateId`) or a batch step (`BatchStep.templateId`,
 * matched on the log's `batchId` + `batchStepNumber`), so usage is counted
 * through those: a few grouped queries for the whole page, not one per row.
 * A one-off manual send records no template, so it is not counted.
 */
export async function countTemplateUsage(templateIds: string[]): Promise<Map<string, number>> {
  const usage = new Map<string, number>()
  if (!templateIds.length) return usage
  const add = (id: string | null | undefined, n: number) => { if (id) usage.set(id, (usage.get(id) ?? 0) + n) }

  const [campaigns, steps] = await Promise.all([
    prisma.campaign.findMany({ where: { templateId: { in: templateIds } }, select: { id: true, templateId: true } }),
    prisma.batchStep.findMany({
      where: { templateId: { in: templateIds } },
      select: { batchId: true, stepNumber: true, templateId: true },
    }),
  ])

  if (campaigns.length) {
    const templateByCampaign = new Map(campaigns.map((c) => [c.id, c.templateId]))
    const groups = await prisma.emailLog.groupBy({
      by: ['campaignId'],
      where: { campaignId: { in: [...templateByCampaign.keys()] }, status: { in: SENT_STATUSES } },
      _count: { _all: true },
    })
    for (const g of groups) add(g.campaignId ? templateByCampaign.get(g.campaignId) : null, g._count._all)
  }

  if (steps.length) {
    const templateByStep = new Map(steps.map((s) => [`${s.batchId}:${s.stepNumber}`, s.templateId]))
    const groups = await prisma.emailLog.groupBy({
      by: ['batchId', 'batchStepNumber'],
      // A log produced by a campaign is already counted above.
      where: {
        batchId: { in: [...new Set(steps.map((s) => s.batchId))] },
        campaignId: null,
        status: { in: SENT_STATUSES },
      },
      _count: { _all: true },
    })
    for (const g of groups) add(templateByStep.get(`${g.batchId}:${g.batchStepNumber}`), g._count._all)
  }
  return usage
}

export async function getTemplatesPage(
  workspaceId: string,
  skip: number,
  take: number,
  brandIds: string[],
  ownerId?: string,
) {
  try {
    const where = { workspaceId, brandId: { in: brandIds }, ...(ownerId ? { ownerId } : {}) }
    const [rows, total] = await Promise.all([
      prisma.emailTemplate.findMany({
        where,
        skip,
        take,
        orderBy: { createdAt: 'desc' },
      }),
      prisma.emailTemplate.count({ where }),
    ])
    const [usage, creators] = await Promise.all([
      countTemplateUsage(rows.map((t) => t.id)),
      prisma.user.findMany({
        where: { id: { in: [...new Set(rows.map((t) => t.ownerId))] }, workspaceId },
        select: { id: true, name: true },
      }),
    ])
    const nameById = new Map(creators.map((u) => [u.id, u.name]))
    const items = rows.map((t) => ({
      ...t,
      createdByName: nameById.get(t.ownerId) ?? null,
      timesUsed: usage.get(t.id) ?? 0,
    }))
    return { items, total }
  } catch (error) {
    console.error('[templates:getTemplatesPage]', error)
    return null
  }
}

export async function createTemplate(data: CreateTemplateInput) {
  try {
    const cleanData = {
      ...data,
      name: stripC0Controls(data.name),
      subject: stripC0Controls(data.subject),
      body: stripC0Controls(data.body),
      variables: data.variables.map(stripC0Controls),
    }
    return await prisma.$transaction(async tx => {
      await lockSignatureBrand(tx, { workspaceId: data.workspaceId }, data.brandId)
      if (!await principalBrandAccessWithin(tx, data.ownerId, data.workspaceId, data.brandId)) return null
      const config = { signatureMode: data.signatureMode ?? 'NONE', signatureId: data.signatureId ?? null }
      await validateTemplateSignatureWithin(tx, data.workspaceId, data.brandId, config)
      return tx.emailTemplate.create({ data: { ...cleanData, ...config } })
    })
  } catch (error) {
    if (error instanceof TemplateSignatureError) throw error
    console.error('[templates:createTemplate]', error)
    return null
  }
}

export async function updateTemplate(id: string, data: UpdateTemplateInput, actor: Actor) {
  try {
    const cleanData = {
      ...data,
      ...(data.name !== undefined ? { name: stripC0Controls(data.name) } : {}),
      ...(data.subject !== undefined ? { subject: stripC0Controls(data.subject) } : {}),
      ...(data.body !== undefined ? { body: stripC0Controls(data.body) } : {}),
      ...(data.variables !== undefined
        ? { variables: data.variables.map(stripC0Controls) }
        : {}),
    }
    return await prisma.$transaction(async tx => {
      const existing = await tx.emailTemplate.findFirst({ where: { id, workspaceId: actor.workspaceId }, select: { brandId: true, ownerId: true } })
      if (!existing) return null
      await lockSignatureBrand(tx, actor, existing.brandId)
      const principal = await tx.user.findFirst({ where: { id: actor.userId, workspaceId: actor.workspaceId }, select: { role: true } })
      if (!principal) return null
      const currentActor = { ...actor, role: principal.role, isAdmin: principal.role === 'ADMIN' }
      if (!currentActor.isAdmin && existing.ownerId !== actor.userId) return null
      if (!await assertBrandAccessWithin(tx, currentActor, existing.brandId, { requireActive: true })) return null
      // Omitted configuration is a real partial edit. In particular, a saved
      // reference to a now-inactive signature stays intact when editing copy.
      let config = {}
      if (data.signatureMode !== undefined || data.signatureId !== undefined) {
        if (!data.signatureMode) throw new TemplateSignatureError('signatureMode is required when changing the signature.', 400)
        config = { signatureMode: data.signatureMode, signatureId: data.signatureId ?? null }
        await validateTemplateSignatureWithin(tx, actor.workspaceId, existing.brandId, { signatureMode: data.signatureMode, signatureId: data.signatureId ?? null })
      }
      return tx.emailTemplate.update({ where: { id, workspaceId: actor.workspaceId }, data: { ...cleanData, ...config } })
    })
  } catch (error) {
    if (error instanceof TemplateSignatureError) throw error
    console.error('[templates:updateTemplate]', error)
    return null
  }
}

export async function deleteTemplate(id: string) {
  try {
    return await prisma.emailTemplate.delete({ where: { id } })
  } catch (error) {
    console.error('[templates:deleteTemplate]', error)
    return null
  }
}
