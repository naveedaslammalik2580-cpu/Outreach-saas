import { mockBrandRecordVisible } from '../brandScope'
/**
 * Notification routes.
 *
 * A member sees only rows addressed to them. Admin rows are separate records,
 * so a member's list can never contain another user's notification text.
 */
import type { NotificationSeverity, NotificationType } from '@/lib/workflow/types'
import { getCurrentUser, getDb, nowIso } from '../store'
import {
  intParam,
  type MockResult,
  notFound,
  ok,
  paginate,
  unauthorized,
} from './shared'

export function handleNotifications(
  method: string,
  path: string,
  params: URLSearchParams,
): MockResult | null {
  const db = getDb()
  const me = getCurrentUser()
  if (!me) return unauthorized()

  /** Only ever the caller's own rows — admins have their own admin copies. */
  const mine = () => db.notifications.filter((n) => n.userId === me.id && mockBrandRecordVisible(n))

  if (path === '/api/notifications' && method === 'GET') {
    let rows = mine()

    if (params.get('unread') === 'true') rows = rows.filter((n) => !n.read)

    const type = params.get('type')
    if (type) rows = rows.filter((n) => n.type === (type as NotificationType))

    const severity = params.get('severity')
    if (severity) rows = rows.filter((n) => n.severity === (severity as NotificationSeverity))

    const sorted = [...rows].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    return ok(paginate(sorted, intParam(params, 'page', 1), intParam(params, 'limit', 20)))
  }

  if (path === '/api/notifications/unread-count' && method === 'GET') {
    return ok({ count: mine().filter((n) => !n.read).length })
  }

  if (path === '/api/notifications/read-all' && method === 'POST') {
    let updated = 0
    for (const n of mine()) {
      if (!n.read) {
        n.read = true
        updated += 1
      }
    }
    return ok({ updated, readAt: nowIso() })
  }

  const read = /^\/api\/notifications\/([^/]+)\/read$/.exec(path)
  if (read && method === 'POST') {
    // Scoped to the caller's own rows, so another user's id reads as missing.
    const notification = mine().find((n) => n.id === read[1])
    if (!notification) return notFound('Notification')
    notification.read = true
    return ok(notification)
  }

  return null
}
