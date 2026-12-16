/**
 * The single authority for "who is asking, and what may they touch".
 *
 * Every real route resolves its actor through here rather than trusting the
 * JWT. The access token carries `workspaceId` as a convenience claim, but a
 * role change or a workspace move must take effect immediately — so role and
 * workspace are always re-read from the database.
 *
 * Nothing in this module accepts a workspace, actor or role supplied by the
 * caller. `targetOwnerId` is the one caller-supplied identity, and it is
 * validated against the actor's own workspace and role before use.
 */
import { Role } from '@prisma/client'
import { prisma } from '@/lib/db/client'
import type { AuthContext } from '@/lib/auth/withAuth'
import { forbiddenResponse, notFoundResponse, unauthorizedResponse } from '@/lib/api/response'
import type { NextResponse } from 'next/server'

export interface Actor {
  userId: string
  /** Authoritative workspace, read from the user row — not from the token. */
  workspaceId: string
  role: Role
  email: string
  name: string
  isAdmin: boolean
}

export type ActorResult = { actor: Actor } | { error: NextResponse }

/**
 * Loads the current actor.
 *
 * Returns 401 rather than 403 when the user row is gone: a deleted user has no
 * session, and saying "forbidden" would confirm the account once existed.
 */
export async function resolveActor(ctx: AuthContext): Promise<ActorResult> {
  // `withAuth` already read this row in this request to check `sessionVersion`,
  // and it selected the columns below at the same time. Reusing it removes a
  // second sequential round trip from every authenticated route without
  // weakening anything: the values are still read from the database, still
  // within the request they authorize, and still never carried between
  // requests. The query is kept as a fallback for any caller that builds an
  // `AuthContext` without it.
  const user =
    ctx.account ??
    (await prisma.user.findUnique({
      where: { id: ctx.userId },
      select: { id: true, workspaceId: true, role: true, email: true, name: true },
    }))
  if (!user) return { error: unauthorizedResponse() }

  return {
    actor: {
      userId: user.id,
      workspaceId: user.workspaceId,
      role: user.role,
      email: user.email,
      name: user.name,
      isAdmin: user.role === Role.ADMIN,
    },
  }
}

/** Guard for endpoints only an admin may call at all. */
export function requireAdmin(actor: Actor): NextResponse | null {
  return actor.isAdmin ? null : forbiddenResponse()
}

/**
 * The owner a write should apply to.
 *
 * A member may only ever act for themselves — naming somebody else is refused
 * outright rather than silently ignored, so a tampered request fails loudly.
 * An admin may act for any member of their own workspace, and only that.
 */
export async function resolveTargetOwner(
  actor: Actor,
  requested: string | undefined | null,
): Promise<{ ownerId: string } | { error: NextResponse }> {
  if (!requested || requested === actor.userId) return { ownerId: actor.userId }
  if (!actor.isAdmin) return { error: forbiddenResponse() }

  const target = await prisma.user.findFirst({
    where: { id: requested, workspaceId: actor.workspaceId },
    select: { id: true },
  })
  // 404, not 403: an admin must not be able to probe for users in other tenants.
  if (!target) return { error: notFoundResponse('Member') }
  return { ownerId: target.id }
}

/**
 * A Prisma `where` fragment scoping a collection to what the actor may read.
 *
 * Admins see their whole workspace; members see only rows they own. Callers
 * spread this into their own filter so scoping can never be forgotten.
 */
export function ownershipScope(actor: Actor, ownerField = 'ownerId'): Record<string, unknown> {
  const scope: Record<string, unknown> = { workspaceId: actor.workspaceId }
  if (!actor.isAdmin) scope[ownerField] = actor.userId
  return scope
}

/**
 * Confirms the actor may act on one record.
 *
 * A record that exists but belongs to somebody else is reported as **404**, so
 * a member cannot use the difference between 403 and 404 to enumerate other
 * users' data. 403 is reserved for operations no member may perform at all.
 */
export function canAccessRecord(
  actor: Actor,
  record: { workspaceId?: string | null; ownerId?: string | null },
): boolean {
  if (record.workspaceId && record.workspaceId !== actor.workspaceId) return false
  if (actor.isAdmin) return true
  return record.ownerId === actor.userId
}

/**
 * Verifies that every id supplied by the caller lives in the actor's workspace.
 *
 * Connecting a record by id is the usual way a cross-tenant reference sneaks
 * in, so relations are checked before use rather than trusted.
 */
export async function assertSameWorkspace(
  actor: Actor,
  refs: {
    leadIds?: string[]
    senderAccountId?: string | null
    templateId?: string | null
    campaignId?: string | null
  },
): Promise<NextResponse | null> {
  if (refs.leadIds?.length) {
    const count = await prisma.lead.count({
      where: { id: { in: refs.leadIds }, workspaceId: actor.workspaceId },
    })
    if (count !== new Set(refs.leadIds).size) return notFoundResponse('Lead')
  }
  if (refs.senderAccountId) {
    const found = await prisma.senderAccount.findFirst({
      where: { id: refs.senderAccountId, workspaceId: actor.workspaceId },
      select: { id: true },
    })
    if (!found) return notFoundResponse('Sender account')
  }
  if (refs.templateId) {
    const found = await prisma.emailTemplate.findFirst({
      where: { id: refs.templateId, workspaceId: actor.workspaceId },
      select: { id: true },
    })
    if (!found) return notFoundResponse('Template')
  }
  if (refs.campaignId) {
    const found = await prisma.campaign.findFirst({
      where: { id: refs.campaignId, workspaceId: actor.workspaceId },
      select: { id: true },
    })
    if (!found) return notFoundResponse('Campaign')
  }
  return null
}
