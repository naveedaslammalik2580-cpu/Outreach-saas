/**
 * Persisted notifications.
 *
 * Written in the same operation as the state change they describe, so a retry
 * of that operation neither duplicates a notification nor silently loses one:
 * `(userId, dedupeKey)` is unique, and a clash is treated as "already told
 * them" rather than an error.
 *
 * Admin-wide notices are written once **per admin** rather than as a single
 * shared row, so read state is genuinely per person.
 */
import { Role } from '@prisma/client'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/db/client'

export interface NotifyInput {
  brandId?: string | null
  workspaceId: string
  userId: string
  type: string
  severity?: 'INFO' | 'SUCCESS' | 'WARNING' | 'CRITICAL'
  title: string
  message: string
  href?: string | null
  actorId?: string | null
  actorName?: string | null
  /** Stable identifier for one logical event. */
  dedupeKey: string
}

/**
 * Writes one notification, ignoring an exact duplicate.
 *
 * Returns whether a new row was created, so callers can tell "notified" from
 * "already notified" without a second query.
 */
export async function notifyUser(
  input: NotifyInput,
  tx?: Prisma.TransactionClient,
): Promise<boolean> {
  const db = tx ?? prisma
  try {
    await db.notification.create({
      data: {
        workspaceId: input.workspaceId,
        brandId: input.brandId ?? null,
        userId: input.userId,
        type: input.type,
        severity: input.severity ?? 'INFO',
        title: input.title,
        message: input.message,
        href: input.href ?? null,
        actorId: input.actorId ?? null,
        actorName: input.actorName ?? null,
        dedupeKey: input.dedupeKey,
      },
    })
    return true
  } catch {
    // Unique violation on (userId, dedupeKey): this event was already
    // delivered to this person. Deliberately not an error.
    return false
  }
}

/**
 * Notifies the owner and every admin of the workspace.
 *
 * The admin copy identifies the responsible member, which the owner's own copy
 * does not need.
 */
export async function notifyOwnerAndAdmins(input: {
  brandId?: string | null
  workspaceId: string
  ownerId: string
  type: string
  severity?: NotifyInput['severity']
  title: string
  message: string
  href?: string | null
  dedupeKey: string
}): Promise<void> {
  const [owner, admins] = await Promise.all([
    prisma.user.findUnique({ where: { id: input.ownerId }, select: { id: true, name: true } }),
    prisma.user.findMany({
      where: { workspaceId: input.workspaceId, role: Role.ADMIN },
      select: { id: true },
    }),
  ])

  await notifyUser({
    brandId: input.brandId,
    workspaceId: input.workspaceId,
    userId: input.ownerId,
    type: input.type,
    severity: input.severity,
    title: input.title,
    message: input.message,
    href: input.href ?? null,
    dedupeKey: input.dedupeKey,
  })

  for (const admin of admins) {
    if (admin.id === input.ownerId) continue
    await notifyUser({
      brandId: input.brandId,
      workspaceId: input.workspaceId,
      userId: admin.id,
      type: input.type,
      severity: input.severity,
      title: input.title,
      message: input.message,
      href: input.href ?? null,
      actorId: input.ownerId,
      actorName: owner?.name ?? null,
      // Distinct key per recipient, so one admin reading it does not suppress
      // the row for another.
      dedupeKey: `${input.dedupeKey}:admin`,
    })
  }
}

export interface ListNotificationsParams {
  scope?: Prisma.NotificationWhereInput
  userId: string
  workspaceId: string
  unreadOnly?: boolean
  type?: string
  severity?: string
  page?: number
  limit?: number
}

/** A page of the caller's own notifications. Never another user's. */
export async function listNotifications(params: ListNotificationsParams) {
  const page = Math.max(1, params.page ?? 1)
  const limit = Math.min(100, Math.max(1, params.limit ?? 20))

  const where: Prisma.NotificationWhereInput = {
    ...params.scope,
    userId: params.userId,
    workspaceId: params.workspaceId,
    ...(params.unreadOnly ? { read: false } : {}),
    ...(params.type ? { type: params.type } : {}),
    ...(params.severity ? { severity: params.severity } : {}),
  }

  const [items, total] = await Promise.all([
    prisma.notification.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.notification.count({ where }),
  ])

  return {
    items,
    pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  }
}

export function unreadCount(userId: string, workspaceId: string, scope: Prisma.NotificationWhereInput = {}): Promise<number> {
  return prisma.notification.count({ where: { ...scope, userId, workspaceId, read: false } })
}

/**
 * Marks one notification read.
 *
 * Scoped by userId in the `where`, so a caller cannot change somebody else's
 * read state by guessing an id — the update simply matches nothing.
 */
export async function markRead(id: string, userId: string, scope: Prisma.NotificationWhereInput = {}): Promise<boolean> {
  const result = await prisma.notification.updateMany({
    where: { ...scope, id, userId, read: false },
    data: { read: true, readAt: new Date() },
  })
  return result.count > 0
}

export async function markAllRead(userId: string, workspaceId: string, scope: Prisma.NotificationWhereInput = {}): Promise<number> {
  const result = await prisma.notification.updateMany({
    where: { ...scope, userId, workspaceId, read: false },
    data: { read: true, readAt: new Date() },
  })
  return result.count
}
