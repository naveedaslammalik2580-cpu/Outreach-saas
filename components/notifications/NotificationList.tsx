'use client'

import Link from 'next/link'
import type { Route } from 'next'
import { formatDistanceToNow } from 'date-fns'
import { Spinner } from '@/components/ui/Spinner'
import { EmptyState } from '@/components/ui/EmptyState'
import {
  notificationTypeMeta,
  type AppNotification,
  type NotificationSeverity,
} from '@/lib/workflow/types'

const SEVERITY_COLOR: Record<NotificationSeverity, string> = {
  INFO: 'rgb(var(--color-accent))',
  SUCCESS: 'rgb(var(--color-success))',
  WARNING: 'rgb(var(--color-warning))',
  CRITICAL: 'rgb(var(--color-danger))',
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
          color: 'rgb(var(--color-danger))',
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
    <ul className="divide-y divide-border">
      {notifications.map((n) => {
        // Through the accessor, never a raw index: `n.type` is a database string,
        // and a type with no display entry used to crash this whole page.
        const meta = notificationTypeMeta(n.type)
        const body = (
          <div className={`flex gap-3 ${compact ? 'px-3 py-2.5' : 'px-4 py-3'}`}>
            <span
              aria-hidden="true"
              className="shrink-0 mt-0.5 w-6 h-6 rounded-lg flex items-center justify-center text-[12px]"
              style={{
                background: `color-mix(in srgb, ${SEVERITY_COLOR[n.severity]} 12%, transparent)`,
                border: `1px solid color-mix(in srgb, ${SEVERITY_COLOR[n.severity]} 25%, transparent)`,
              }}
            >
              {meta.icon}
            </span>

            <span className="min-w-0 flex-1 pr-12">
              <span className="flex items-center gap-2">
                <span
                  className={`text-[13px] truncate ${
                    n.read ? 'text-muted font-medium' : 'text-ink font-semibold'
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
                className="block focus-visible:bg-bg3 hover:bg-bg3 transition-colors"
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
