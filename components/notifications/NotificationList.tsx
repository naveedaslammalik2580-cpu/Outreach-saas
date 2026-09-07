'use client'

import Link from 'next/link'
import type { Route } from 'next'
import { formatDistanceToNow } from 'date-fns'
import { Spinner } from '@/components/ui/Spinner'
import { EmptyState } from '@/components/ui/EmptyState'
import {
  NOTIFICATION_TYPE_META,
  type AppNotification,
  type NotificationSeverity,
} from '@/lib/workflow/types'

const SEVERITY_COLOR: Record<NotificationSeverity, string> = {
  INFO: '#4f8ef7',
  SUCCESS: '#10b981',
  WARNING: '#f59e0b',
  CRITICAL: '#ef4444',
}

interface NotificationListProps {
  notifications: AppNotification[]
  loading: boolean
  error: string | null
  onMarkRead: (id: string) => void
  /** Called after a deep link is followed, so panels can close themselves. */
  onNavigate?: () => void
  emptyTitle?: string
  emptyDescription?: string
  compact?: boolean
}

export function NotificationList({
  notifications,
  loading,
  error,
  onMarkRead,
  onNavigate,
  emptyTitle = 'No notifications',
  emptyDescription = 'Imports, approvals, replies and sender alerts will appear here.',
  compact = false,
}: NotificationListProps) {
  if (loading) {
    return (
      <div className="flex justify-center py-10" role="status" aria-label="Loading notifications">
        <Spinner />
      </div>
    )
  }

  if (error) {
    return (
      <div
        role="alert"
        className="m-3 px-3 py-2.5 rounded-lg text-xs font-medium"
        style={{
          background: 'rgba(239,68,68,0.1)',
          border: '1px solid rgba(239,68,68,0.3)',
          color: '#ef4444',
        }}
      >
        {error}
      </div>
    )
  }

  if (notifications.length === 0) {
    return <EmptyState icon="🔔" title={emptyTitle} description={emptyDescription} />
  }

  return (
    <ul className="divide-y divide-[rgba(255,255,255,0.06)]">
      {notifications.map((n) => {
        const meta = NOTIFICATION_TYPE_META[n.type]
        const body = (
          <div className={`flex gap-3 ${compact ? 'px-3 py-2.5' : 'px-4 py-3'}`}>
            <span
              aria-hidden="true"
              className="shrink-0 mt-0.5 w-6 h-6 rounded-lg flex items-center justify-center text-[12px]"
              style={{
                background: `${SEVERITY_COLOR[n.severity]}1f`,
                border: `1px solid ${SEVERITY_COLOR[n.severity]}40`,
              }}
            >
              {meta.icon}
            </span>

            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2">
                <span
                  className={`text-[13px] truncate ${
                    n.read ? 'text-muted font-medium' : 'text-[#f0f0f8] font-semibold'
                  }`}
                >
                  {n.title}
                </span>
                {!n.read && (
                  <span
                    aria-label="Unread"
                    className="shrink-0 w-1.5 h-1.5 rounded-full"
                    style={{ background: SEVERITY_COLOR[n.severity] }}
                  />
                )}
              </span>

              <span className="block text-[11px] text-muted mt-0.5 leading-relaxed">
                {n.message}
              </span>

              <span className="flex items-center gap-2 mt-1 text-[10px] text-muted">
                <span>{formatDistanceToNow(new Date(n.createdAt), { addSuffix: true })}</span>
                {n.actorName && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>by {n.actorName}</span>
                  </>
                )}
              </span>
            </span>
          </div>
        )

        return (
          <li key={n.id} className="relative group">
            {n.href ? (
              <Link
                href={n.href as Route}
                onClick={() => {
                  if (!n.read) onMarkRead(n.id)
                  onNavigate?.()
                }}
                className="block hover:bg-[rgba(255,255,255,0.03)] transition-colors"
              >
                {body}
              </Link>
            ) : (
              <div>{body}</div>
            )}

            {!n.read && (
              <button
                type="button"
                onClick={() => onMarkRead(n.id)}
                className="absolute top-2 right-2 text-[10px] text-muted hover:text-accent opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity px-1.5 py-1"
              >
                Mark read
              </button>
            )}
          </li>
        )
      })}
    </ul>
  )
}
