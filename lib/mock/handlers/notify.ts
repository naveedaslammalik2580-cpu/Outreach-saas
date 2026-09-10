/**
 * Creating notifications.
 *
 * Separate from the notification routes so any handler can raise an event
 * without importing the router. Every notification carries a `dedupeKey`; an
 * event that is already recorded for the same recipient is not repeated.
 */
import type { AppNotification, NotificationType } from '@/lib/workflow/types'
import { NOTIFICATION_TYPE_META } from '@/lib/workflow/types'
import { WORKSPACE_ID } from '../data'
import { getDb, getCurrentUser, nextId, nowIso } from '../store'

interface NotifyInput {
  brandId?: string
  /** Recipient. Admin-facing copies are addressed to each admin explicitly. */
  userId: string
  type: NotificationType
  title: string
  message: string
  href?: string | null
  /** Stable per-event key; a repeat for the same recipient is dropped. */
  dedupeKey: string
  /** The user whose action caused this, when it is not the recipient. */
  actorId?: string | null
  actorName?: string | null
}

/** Adds one notification unless the same event already exists for that user. */
export function notify(input: NotifyInput): AppNotification | null {
  const db = getDb()

  const duplicate = db.notifications.some(
    (n) => n.userId === input.userId && n.dedupeKey === input.dedupeKey,
  )
  if (duplicate) return null

  const notification: AppNotification = {
    id: nextId('ntf'),
    brandId: input.brandId,
    workspaceId: db.users.find(user => user.id === input.userId)?.workspaceId ?? WORKSPACE_ID,
    userId: input.userId,
    type: input.type,
    severity: NOTIFICATION_TYPE_META[input.type].severity,
    title: input.title,
    message: input.message,
    read: false,
    createdAt: nowIso(),
    href: input.href ?? null,
    actorId: input.actorId ?? null,
    actorName: input.actorName ?? null,
    dedupeKey: input.dedupeKey,
    seeded: false,
  }

  db.notifications.unshift(notification)
  return notification
}

/**
 * Raises an event for its owner and, separately, for every admin.
 *
 * Admins get their own row so it can name the responsible user without the
 * owner's copy leaking anyone else's identity.
 */
export function notifyOwnerAndAdmins(
  input: NotifyInput & { adminMessage?: string },
): void {
  const db = getDb()
  const actor = getCurrentUser()
  const owner = db.users.find((u) => u.id === input.userId)

  notify(input)

  for (const admin of db.users.filter((u) => u.role === 'ADMIN' && u.workspaceId === owner?.workspaceId)) {
    if (admin.id === input.userId) continue
    notify({
      ...input,
      userId: admin.id,
      message: input.adminMessage ?? input.message,
      actorId: owner?.id ?? actor?.id ?? null,
      actorName: owner?.name ?? actor?.name ?? null,
      dedupeKey: `${input.dedupeKey}:admin`,
    })
  }
}
