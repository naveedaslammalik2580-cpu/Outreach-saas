/**
 * The single authority for "which brands may this actor touch, and which
 * records inside them".
 *
 * ── Two independent checks, never one ─────────────────────────────────────
 *
 * Brand membership and record ownership are **separate**. Being assigned to a
 * brand grants the right to work *in* it; it grants no right to read another
 * member's leads, replies, campaigns or sends inside it. Every scoped query
 * therefore applies both:
 *
 *     brand scope   →  which brands (role + BrandMembership)
 *     owner scope   →  whose records within them (unchanged from Phase 5)
 *
 * Collapsing these into one check is the mistake this module exists to
 * prevent: it is what turns "Raf can work on Tetragenuis" into "Raf can read
 * Mira's Tetragenuis pipeline".
 *
 * ── Roles ─────────────────────────────────────────────────────────────────
 *
 * ADMIN  — every brand in their own workspace, and every record in it. Needs
 *          no BrandMembership rows: access follows from the role, so an admin
 *          cannot be locked out of their own workspace by a missing grant.
 * USER   — only brands they hold a BrandMembership for, and within those, only
 *          records they own.
 *
 * Neither may ever reach another workspace. A brand id from another tenant is
 * indistinguishable, to the caller, from one that does not exist.
 *
 * ── What is never authorization ───────────────────────────────────────────
 *
 * A brand id in a query string, a request body, a header, a cookie or the
 * client's remembered selection is a *request*, never evidence. Every function
 * here re-derives what is permitted from the database and intersects the
 * request with it.
 */
import { BrandStatus } from '@prisma/client'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/db/client'
import { forbiddenResponse, notFoundResponse } from '@/lib/api/response'
import type { NextResponse } from 'next/server'
import type { Actor } from './authz'

/** A brand as the UI and the access checks need it. */
export interface BrandSummary {
  id: string
  name: string
  slug: string
  status: BrandStatus
}

export type BrandResult<T> = { ok: true; value: T } | { ok: false; error: NextResponse }

/**
 * Guard for endpoints only a workspace admin may call at all.
 *
 * 403, not 404: these are operations no member may perform under any
 * circumstances, so refusing them reveals nothing about what exists.
 */
export function requireWorkspaceAdmin(actor: Actor): NextResponse | null {
  return actor.isAdmin ? null : forbiddenResponse()
}

/**
 * Every brand id the actor may work in, as ids only.
 *
 * Admins get their whole workspace. Members get exactly their memberships —
 * never "all brands because they are a member of one".
 *
 * Returns `[]` for a member with no assignments. That is a real state, not an
 * error: a member who has been invited but not yet assigned to a brand sees a
 * "no brand access assigned" screen and no operational data at all. Callers
 * must treat an empty array as "match nothing", which is what `brandScope`
 * below does.
 */
export async function listAccessibleBrandIds(
  actor: Actor,
  options: { includeArchived?: boolean } = {},
): Promise<string[]> {
  const statusFilter = options.includeArchived ? {} : { status: BrandStatus.ACTIVE }

  if (actor.isAdmin) {
    const brands = await prisma.brand.findMany({
      where: { workspaceId: actor.workspaceId, ...statusFilter },
      select: { id: true },
    })
    return brands.map((b) => b.id)
  }

  const memberships = await prisma.brandMembership.findMany({
    where: {
      userId: actor.userId,
      workspaceId: actor.workspaceId,
    },
    select: { brandId: true },
  })
  const brands = await prisma.brand.findMany({
    where: { id: { in: memberships.map((m) => m.brandId) }, workspaceId: actor.workspaceId, ...statusFilter },
    select: { id: true },
  })
  return brands.map((b) => b.id)
}

/**
 * The same set, with the fields a selector needs.
 *
 * Archived brands are included by default here, because historical records
 * still have to render their brand name. Use `includeArchived: false` when
 * offering a choice for *new* work.
 */
export async function listAccessibleBrands(
  actor: Actor,
  options: { includeArchived?: boolean } = { includeArchived: true },
): Promise<BrandSummary[]> {
  const statusFilter = options.includeArchived ? {} : { status: BrandStatus.ACTIVE }

  if (actor.isAdmin) {
    return prisma.brand.findMany({
      where: { workspaceId: actor.workspaceId, ...statusFilter },
      select: { id: true, name: true, slug: true, status: true, defaultSignatureId: true },
      orderBy: { name: 'asc' },
    })
  }

  const ids = await listAccessibleBrandIds(actor, options)
  return prisma.brand.findMany({
    where: { id: { in: ids }, workspaceId: actor.workspaceId, ...statusFilter },
    select: { id: true, name: true, slug: true, status: true, defaultSignatureId: true },
    orderBy: { name: 'asc' },
  })
}

/**
 * Confirms the actor may work in one named brand.
 *
 * **404, never 403.** A brand belonging to another workspace, a brand the
 * member is not assigned to, and a brand id that was never issued must all
 * look identical from outside — otherwise the difference between the two
 * responses enumerates the tenant.
 *
 * `requireActive` is for operations that *start* something: a campaign, an
 * import, a send. Reading an archived brand's history stays allowed.
 */
export async function requireBrandAccess(
  actor: Actor,
  brandId: string | null | undefined,
  options: { requireActive?: boolean } = {},
): Promise<BrandResult<BrandSummary>> {
  if (!brandId) {
    return { ok: false, error: notFoundResponse('Brand') }
  }

  const brand = await prisma.brand.findFirst({
    // The workspace filter is on the query, not checked afterwards: a brand
    // from another tenant simply does not exist as far as this read is
    // concerned, so there is no object to leak.
    where: { id: brandId, workspaceId: actor.workspaceId },
    select: { id: true, name: true, slug: true, status: true, defaultSignatureId: true },
  })
  if (!brand) return { ok: false, error: notFoundResponse('Brand') }

  if (!actor.isAdmin) {
    const membership = await prisma.brandMembership.findFirst({
      where: { brandId: brand.id, userId: actor.userId, workspaceId: actor.workspaceId },
      select: { id: true },
    })
    // Same 404. An unassigned brand is not "forbidden", it is not there.
    if (!membership) return { ok: false, error: notFoundResponse('Brand') }
  }

  if (options.requireActive && brand.status !== BrandStatus.ACTIVE) {
    return {
      ok: false,
      error: forbiddenResponse(
        `“${brand.name}” is archived. Archived brands keep their history but cannot start new work.`,
      ),
    }
  }

  return { ok: true, value: brand }
}

/**
 * The same check inside a transaction.
 *
 * Writes that create or move records must validate brand access against the
 * *same* snapshot they write in, or a membership revoked mid-request can still
 * produce a row. Callers pass their transaction client.
 */
export async function assertBrandAccessWithin(
  tx: Prisma.TransactionClient,
  actor: Actor,
  brandId: string,
  options: { requireActive?: boolean } = {},
): Promise<boolean> {
  const brand = await tx.brand.findFirst({
    where: { id: brandId, workspaceId: actor.workspaceId },
    select: { id: true, status: true },
  })
  if (!brand) return false
  if (options.requireActive && brand.status !== BrandStatus.ACTIVE) return false
  if (actor.isAdmin) return true

  const membership = await tx.brandMembership.findFirst({
    where: { brandId, userId: actor.userId, workspaceId: actor.workspaceId },
    select: { id: true },
  })
  return membership !== null
}

/** Re-read the principal as well as their grant inside a material write. */
export async function principalBrandAccessWithin(
  tx: Prisma.TransactionClient,
  userId: string,
  workspaceId: string,
  brandId: string,
  requireActive = true,
): Promise<boolean> {
  const user = await tx.user.findFirst({
    where: { id: userId, workspaceId },
    select: { id: true, workspaceId: true, role: true, email: true, name: true },
  })
  if (!user) return false
  return assertBrandAccessWithin(tx, {
    userId: user.id, workspaceId: user.workspaceId, role: user.role,
    email: user.email, name: user.name, isAdmin: user.role === 'ADMIN',
  }, brandId, { requireActive })
}

/**
 * A Prisma `where` fragment scoping a collection to what the actor may read.
 *
 * This is the function every list endpoint spreads into its filter, so brand
 * scoping cannot be forgotten one route at a time.
 *
 * Three things happen here:
 *
 *  1. the workspace is pinned;
 *  2. `brandId` is constrained to the accessible set, intersected with the
 *     caller's requested brand if they named one;
 *  3. for a member, `ownerId` is pinned to themselves — the second, separate
 *     check that brand membership does not replace.
 *
 * An accessible set of `[]` yields `brandId: { in: [] }`, which matches no
 * rows. A member with no brand assignments therefore reads nothing, rather
 * than falling through to an unscoped query.
 */
export function brandScope(
  actor: Actor,
  accessibleBrandIds: string[],
  options: { requestedBrandId?: string | null; ownerField?: string | null } = {},
): Record<string, unknown> {
  const { requestedBrandId, ownerField = 'ownerId' } = options

  const brandIds =
    requestedBrandId && accessibleBrandIds.includes(requestedBrandId)
      ? [requestedBrandId]
      : requestedBrandId
        ? // Asked for a brand they may not see. Match nothing — do not silently
          // widen the query to every brand they *can* see, which would answer a
          // different question than the one asked and hide the refusal.
          []
        : accessibleBrandIds

  const scope: Record<string, unknown> = {
    workspaceId: actor.workspaceId,
    brandId: { in: brandIds },
  }
  if (!actor.isAdmin && ownerField) scope[ownerField] = actor.userId
  return scope
}

/**
 * The same scope for models that carry no `workspaceId` of their own —
 * FollowUp, CampaignLead, BatchRecipient and BatchRecipientStep. Their brand
 * key is what places them, and the brand's own key places the brand.
 */
export function brandOnlyScope(
  actor: Actor,
  accessibleBrandIds: string[],
  options: { requestedBrandId?: string | null; ownerField?: string | null } = {},
): Record<string, unknown> {
  const scope = brandScope(actor, accessibleBrandIds, options)
  delete scope['workspaceId']
  return scope
}

/**
 * Confirms the actor may act on one already-loaded record.
 *
 * Both checks, in order: the record's brand must be accessible, *and* — for a
 * member — the record must be theirs. A record failing either reads as **404**,
 * so a member cannot use the difference between 403 and 404 to discover that a
 * colleague's lead exists.
 */
export function canAccessBrandRecord(
  actor: Actor,
  accessibleBrandIds: string[],
  record: { workspaceId?: string | null; brandId?: string | null; ownerId?: string | null },
): boolean {
  if (record.workspaceId && record.workspaceId !== actor.workspaceId) return false
  if (!record.brandId || !accessibleBrandIds.includes(record.brandId)) return false
  if (actor.isAdmin) return true
  return record.ownerId === actor.userId
}

/**
 * Loads one record and confirms access in a single step.
 *
 * Prefer this to a bare `findUnique` followed by a hand-written check: the
 * hand-written version is where a missing brand test tends to survive review.
 */
export async function requireBrandRecordAccess<
  T extends { workspaceId?: string | null; brandId?: string | null; ownerId?: string | null },
>(
  actor: Actor,
  record: T | null,
  label: string,
  accessibleBrandIds?: string[] | { requireActive: boolean },
): Promise<BrandResult<T>> {
  if (!record) return { ok: false, error: notFoundResponse(label) }
  const ids = Array.isArray(accessibleBrandIds) ? accessibleBrandIds :
    await listAccessibleBrandIds(actor, { includeArchived: !accessibleBrandIds?.requireActive })
  if (!canAccessBrandRecord(actor, ids, record)) {
    return { ok: false, error: notFoundResponse(label) }
  }
  return { ok: true, value: record }
}

/**
 * Verifies that every id the caller supplied belongs to the *named brand*.
 *
 * Connecting a record by id is how a cross-brand reference gets in, and the
 * composite foreign keys in the schema reject most of them at write time. This
 * exists so the API answers a clear 404 first, rather than surfacing a raw
 * constraint violation, and so it also covers the nullable optional pointers
 * that a SET NULL key cannot carry the brand for.
 *
 * A reference outside the brand is reported as not-found — from the caller's
 * point of view, a lead in another brand is a lead they cannot see.
 */
export async function assertSameBrand(
  actor: Actor,
  brandId: string,
  refs: {
    leadIds?: string[]
    senderAccountId?: string | null
    templateId?: string | null
    campaignId?: string | null
    batchId?: string | null
  },
): Promise<NextResponse | null> {
  const base = { workspaceId: actor.workspaceId, brandId, ...(actor.isAdmin ? {} : { ownerId: actor.userId }) }

  if (refs.leadIds?.length) {
    const unique = Array.from(new Set(refs.leadIds))
    const count = await prisma.lead.count({ where: { ...base, id: { in: unique } } })
    if (count !== unique.length) return notFoundResponse('Lead')
  }
  if (refs.senderAccountId) {
    // Senders are shared by brand, not owned: any sender on this brand will do.
    const found = await prisma.senderAccount.findFirst({
      where: { workspaceId: actor.workspaceId, brandId, id: refs.senderAccountId },
      select: { id: true },
    })
    if (!found) return notFoundResponse('Sender account')
  }
  if (refs.templateId) {
    const found = await prisma.emailTemplate.findFirst({
      where: { ...base, id: refs.templateId },
      select: { id: true },
    })
    if (!found) return notFoundResponse('Template')
  }
  if (refs.campaignId) {
    const found = await prisma.campaign.findFirst({
      where: { ...base, id: refs.campaignId },
      select: { id: true },
    })
    if (!found) return notFoundResponse('Campaign')
  }
  if (refs.batchId) {
    const found = await prisma.outreachBatch.findFirst({
      where: { ...base, id: refs.batchId },
      select: { id: true },
    })
    if (!found) return notFoundResponse('Batch')
  }
  return null
}

/**
 * Reads the requested brand from a URL.
 *
 * `all` and an absent parameter both mean "every brand I may see". The value
 * is only ever a filter narrowing an already-authorized set — it is never
 * itself the authorization.
 */
export function readBrandParam(searchParams: URLSearchParams): string | null {
  const raw = searchParams.get('brandId')?.trim()
  if (!raw || raw === 'all') return null
  return raw
}

/**
 * Actor plus brand scope, in one call.
 *
 * Almost every authenticated route needs the same three things: who is asking,
 * which brands they may see, and which brand (if any) they asked to filter to.
 * Resolving them together keeps a route from accidentally computing one and
 * forgetting another.
 */
export interface BrandContext {
  actor: Actor
  /** Every brand the actor may work in, archived included. */
  accessibleBrandIds: string[]
  /** The brand named in the request, if it is one they may see. */
  requestedBrandId: string | null
}

export async function resolveBrandContext(
  actor: Actor,
  url: string,
): Promise<BrandContext> {
  const { searchParams } = new URL(url)
  const requestedBrandId = readBrandParam(searchParams)
  const accessibleBrandIds = await listAccessibleBrandIds(actor, { includeArchived: true })
  return { actor, accessibleBrandIds, requestedBrandId }
}

/**
 * The brand ids a list endpoint should read, honouring an explicit filter.
 *
 * A brand the actor may not see narrows the result to nothing rather than
 * being ignored — silently widening to "everything you can see" would answer a
 * question the caller did not ask and hide the refusal.
 */
export function scopedBrandIds(ctx: BrandContext): string[] {
  if (!ctx.requestedBrandId) return ctx.accessibleBrandIds
  return ctx.accessibleBrandIds.includes(ctx.requestedBrandId) ? [ctx.requestedBrandId] : []
}

/** The owner filter that sits alongside brand scope. Admins see all owners. */
export function ownerFilter(actor: Actor): string | undefined {
  return actor.isAdmin ? undefined : actor.userId
}

/** Workspace notices appear only in the admin's All Brands context. */
export async function notificationScope(actor: Actor, url: string): Promise<Prisma.NotificationWhereInput> {
  const context = await resolveBrandContext(actor, url)
  const brands = { brandId: { in: scopedBrandIds(context) } }
  return { workspaceId: actor.workspaceId, userId: actor.userId,
    ...(actor.isAdmin && !context.requestedBrandId ? { OR: [brands, { brandId: null }] } : brands),
  }
}
