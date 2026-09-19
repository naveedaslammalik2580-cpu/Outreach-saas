/**
 * Brand and brand-membership persistence.
 *
 * Authorization does not live here — `lib/server/brandAccess.ts` owns that.
 * This module owns the shape rules: slug normalization, the archive-instead-of-
 * delete policy, and the atomicity of member assignment.
 */
import { BrandStatus, Prisma } from '@prisma/client'
import { prisma } from './client'

/**
 * The canonical slug form.
 *
 * Lower-cased, non-alphanumerics collapsed to single hyphens, trimmed. Every
 * write path runs this, so `Pentium Solution`, `pentium solution` and
 * `Pentium--Solution` all resolve to `pentium-solution` and collide under the
 * per-workspace unique index rather than creating three near-identical brands.
 */
export function normalizeBrandSlug(input: string): string {
  return input
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/, '')
}

/** Thrown when a workspace already has a brand with this slug. */
export class DuplicateBrandError extends Error {
  constructor() {
    super('A brand with that name or slug already exists in this workspace.')
    this.name = 'DuplicateBrandError'
  }
}

/**
 * Thrown when a hard delete would destroy records.
 *
 * The database refuses this too — every operational child holds a NO ACTION
 * key on Brand — but a constraint violation is a poor error message, and the
 * counts are what let an admin decide whether to archive instead.
 */
export class BrandHasRecordsError extends Error {
  constructor(readonly counts: Record<string, number>) {
    super('This brand still has records. Archive it instead of deleting it.')
    this.name = 'BrandHasRecordsError'
  }
}

export interface CreateBrandInput {
  workspaceId: string
  name: string
  slug?: string
  logoUrl?: string | null
  websiteUrl?: string | null
}

export async function createBrand(input: CreateBrandInput) {
  const name = input.name.trim()
  const slug = normalizeBrandSlug(input.slug?.trim() || name)
  if (!name) throw new Error('Brand name is required.')
  if (!slug) throw new Error('Brand slug could not be derived from the name.')

  try {
    return await prisma.brand.create({
      data: {
        workspaceId: input.workspaceId,
        name,
        slug,
        logoUrl: input.logoUrl?.trim() || null,
        websiteUrl: input.websiteUrl?.trim() || null,
      },
    })
  } catch (error) {
    if (isUniqueViolation(error)) throw new DuplicateBrandError()
    throw error
  }
}

export interface UpdateBrandInput {
  name?: string
  slug?: string
  logoUrl?: string | null
  websiteUrl?: string | null
  status?: BrandStatus
  /**
   * The brand's default signature, or null for none. Absent leaves it alone.
   *
   * Validated by `setBrandDefaultSignature`, not here: the id must name an
   * active signature of this same brand, and that is a read the caller must
   * not be able to skip. The composite foreign key refuses a cross-brand or
   * cross-tenant id independently.
   */
  defaultSignatureId?: string | null
}

export async function updateBrand(id: string, workspaceId: string, input: UpdateBrandInput) {
  const data: Prisma.BrandUpdateInput = {}
  if (input.name !== undefined) {
    const name = input.name.trim()
    if (!name) throw new Error('Brand name is required.')
    data.name = name
  }
  if (input.slug !== undefined) {
    const slug = normalizeBrandSlug(input.slug)
    if (!slug) throw new Error('Brand slug could not be derived.')
    data.slug = slug
  }
  if (input.logoUrl !== undefined) data.logoUrl = input.logoUrl?.trim() || null
  if (input.websiteUrl !== undefined) data.websiteUrl = input.websiteUrl?.trim() || null
  if (input.status !== undefined) data.status = input.status

  try {
    // updateMany with the workspace in the filter, so an id from another tenant
    // updates nothing rather than throwing a distinguishable error.
    const result = await prisma.brand.updateMany({ where: { id, workspaceId }, data })
    if (result.count === 0) return null
    return prisma.brand.findUnique({ where: { id } })
  } catch (error) {
    if (isUniqueViolation(error)) throw new DuplicateBrandError()
    throw error
  }
}

/**
 * Point a brand at one of its own active signatures, or at none.
 *
 * Separate from `updateBrand` because it is the only brand field whose value
 * has to be checked against another table. Both statements run in one
 * transaction so the signature cannot be deactivated between the check and the
 * write.
 *
 * Returns null when the brand is not this workspace's, and
 * `SIGNATURE_NOT_FOUND` when the id is not an active signature of this brand —
 * which is also what a cross-brand or cross-tenant id produces, so neither is
 * confirmed to exist.
 */
export async function setBrandDefaultSignature(
  id: string,
  workspaceId: string,
  signatureId: string | null,
): Promise<{ ok: true } | { ok: false; reason: 'BRAND_NOT_FOUND' | 'SIGNATURE_NOT_FOUND' }> {
  return prisma.$transaction(async (tx) => {
    const brand = await tx.brand.findFirst({ where: { id, workspaceId }, select: { id: true } })
    if (!brand) return { ok: false as const, reason: 'BRAND_NOT_FOUND' as const }

    if (signatureId) {
      const signature = await tx.emailSignature.findFirst({
        where: { id: signatureId, workspaceId, brandId: id, isActive: true },
        select: { id: true },
      })
      if (!signature) return { ok: false as const, reason: 'SIGNATURE_NOT_FOUND' as const }
    }

    await tx.brand.updateMany({ where: { id, workspaceId }, data: { defaultSignatureId: signatureId } })
    return { ok: true as const }
  })
}

/** Counts every operational record that would be destroyed by a hard delete. */
export async function countBrandRecords(brandId: string): Promise<Record<string, number>> {
  const [leads, senderAccounts, templates, campaigns, batches, emailLogs, replies, workItems,
    imports, followUps, activity, notifications, suppressions] = await Promise.all([
    prisma.lead.count({ where: { brandId } }),
    prisma.senderAccount.count({ where: { brandId } }),
    prisma.emailTemplate.count({ where: { brandId } }),
    prisma.campaign.count({ where: { brandId } }),
    prisma.outreachBatch.count({ where: { brandId } }),
    prisma.emailLog.count({ where: { brandId } }),
    prisma.leadReply.count({ where: { brandId } }),
    prisma.sendWorkItem.count({ where: { brandId } }),
    prisma.leadImportPreview.count({ where: { brandId } }),
    prisma.followUp.count({ where: { brandId } }),
    prisma.activityLog.count({ where: { brandId } }),
    prisma.notification.count({ where: { brandId } }),
    prisma.emailSuppression.count({ where: { sourceBrandId: brandId } }),
  ])
  return { leads, senderAccounts, templates, campaigns, batches, emailLogs, replies, workItems,
    imports, followUps, activity, notifications, suppressions }
}

/**
 * Archives a brand. Deletes nothing.
 *
 * Archiving withdraws the right to start new work — campaigns, imports and
 * sending all refuse an archived brand — while every lead, message, reply and
 * report stays exactly where it was and still renders its brand name.
 */
export function archiveBrand(id: string, workspaceId: string) {
  return prisma.brand.updateMany({
    where: { id, workspaceId },
    data: { status: BrandStatus.ARCHIVED },
  })
}

export function restoreBrand(id: string, workspaceId: string) {
  return prisma.brand.updateMany({
    where: { id, workspaceId },
    data: { status: BrandStatus.ACTIVE },
  })
}

/**
 * Hard-deletes a brand, and only if it holds nothing.
 *
 * The database would refuse anyway. This refuses first, with the counts, so an
 * admin is told what they would have destroyed rather than shown a foreign-key
 * error — and so the answer is the same whichever way the call arrives.
 */
export async function deleteBrand(id: string, workspaceId: string) {
  const brand = await prisma.brand.findFirst({ where: { id, workspaceId }, select: { id: true } })
  if (!brand) return { count: 0 }
  const counts = await countBrandRecords(id)
  if (Object.values(counts).some((n) => n > 0)) throw new BrandHasRecordsError(counts)
  return prisma.brand.deleteMany({ where: { id, workspaceId } })
}

/** Every brand in a workspace, with membership and record counts for the admin list. */
export async function listWorkspaceBrands(workspaceId: string) {
  const brands = await prisma.brand.findMany({
    where: { workspaceId },
    orderBy: [{ status: 'asc' }, { name: 'asc' }],
    include: {
      _count: { select: { memberships: true, leads: true, campaigns: true, senderAccounts: true } },
    },
  })
  return brands
}

/** The members assigned to one brand. */
export function listBrandMembers(brandId: string, workspaceId: string) {
  return prisma.brandMembership.findMany({
    where: { brandId, workspaceId },
    select: {
      id: true,
      createdAt: true,
      user: { select: { id: true, name: true, email: true, role: true } },
    },
    orderBy: { user: { name: 'asc' } },
  })
}

/**
 * Replaces a member's brand assignments, atomically.
 *
 * The whole set is written in one transaction: a partial assignment would
 * leave a member able to see some brands an admin thought they had removed, or
 * unable to see brands an admin thought they had granted.
 *
 * Every id is re-validated against the workspace *inside* the transaction, so
 * a brand deleted or moved between the request and the write cannot slip
 * through. Ids that do not resolve are reported, not silently dropped.
 */
export async function setMemberBrands(input: {
  workspaceId: string
  userId: string
  brandIds: string[]
}): Promise<{ ok: true; assigned: string[] } | { ok: false; invalid: string[] }> {
  const requested = input.brandIds
  if (new Set(requested).size !== requested.length) return { ok: false, invalid: requested }

  return prisma.$transaction(async (tx) => {
    const member = await tx.user.findFirst({
      where: { id: input.userId, workspaceId: input.workspaceId },
      select: { id: true },
    })
    if (!member) return { ok: false as const, invalid: requested }

    const valid = await tx.brand.findMany({
      where: { id: { in: requested }, workspaceId: input.workspaceId, status: BrandStatus.ACTIVE },
      select: { id: true },
    })
    const validIds = new Set(valid.map((b) => b.id))
    const invalid = requested.filter((id) => !validIds.has(id))
    // A cross-workspace or unknown brand id fails the whole assignment. Partial
    // success here would mean an admin believes they granted access they did not.
    if (invalid.length > 0) return { ok: false as const, invalid }

    await tx.brandMembership.deleteMany({
      where: { userId: input.userId, workspaceId: input.workspaceId },
    })
    if (requested.length > 0) {
      await tx.brandMembership.createMany({
        data: requested.map((brandId) => ({
          workspaceId: input.workspaceId,
          brandId,
          userId: input.userId,
        })),
      })
    }
    return { ok: true as const, assigned: requested }
  })
}

/**
 * Grants one brand to one member, idempotently.
 *
 * `skipDuplicates` makes a repeated assignment a no-op rather than a unique
 * violation — the unique index on `(brandId, userId)` is what guarantees there
 * is never a second row.
 */
export async function addMemberBrand(input: {
  workspaceId: string
  userId: string
  brandId: string
}): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const brand = await tx.brand.findFirst({ where: { id: input.brandId, workspaceId: input.workspaceId, status: BrandStatus.ACTIVE } })
    const member = await tx.user.findFirst({ where: { id: input.userId, workspaceId: input.workspaceId } })
    if (!brand || !member) return false
    const existing = await tx.brandMembership.findFirst({ where: input })
    if (existing) return false
    await tx.brandMembership.create({ data: input })
    return true
  })
}

/**
 * Revokes one brand from one member.
 *
 * Removes future access and **deletes nothing else**. The member's leads,
 * messages, replies and history in that brand stay exactly as they were, still
 * attributed to them; they simply stop being able to reach them.
 */
export async function removeMemberBrand(input: {
  workspaceId: string
  userId: string
  brandId: string
}): Promise<boolean> {
  const result = await prisma.brandMembership.deleteMany({
    where: { workspaceId: input.workspaceId, userId: input.userId, brandId: input.brandId },
  })
  return result.count > 0
}

/** The brand ids one member is assigned to. Used by the members list. */
export async function memberBrandIds(workspaceId: string, userId: string): Promise<string[]> {
  const rows = await prisma.brandMembership.findMany({
    where: { workspaceId, userId },
    select: { brandId: true },
  })
  return rows.map((r) => r.brandId)
}

/**
 * Brand assignments for many members at once, keyed by user id.
 *
 * `memberBrandIds` per member was one query per person on the members list; this
 * is one query for the whole list, with the same filter. Every requested user is
 * present in the result, with an empty list when they have no assignments.
 */
export async function memberBrandIdsByUser(workspaceId: string, userIds: string[]): Promise<Map<string, string[]>> {
  const byUser = new Map<string, string[]>(userIds.map((id) => [id, []]))
  if (userIds.length === 0) return byUser
  const rows = await prisma.brandMembership.findMany({
    where: { workspaceId, userId: { in: userIds } },
    select: { userId: true, brandId: true },
  })
  for (const row of rows) byUser.get(row.userId)?.push(row.brandId)
  return byUser
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  )
}
