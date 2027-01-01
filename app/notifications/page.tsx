'use client'

import { useCallback, useState } from 'react'
import useSWR from 'swr'
import { DashboardLayout } from '@/components/layout/DashboardLayout'
import { PageHeader } from '@/components/ui/PageHeader'
import { Button } from '@/components/ui/Button'
import { Pagination } from '@/components/ui/Pagination'
import { NotificationList } from '@/components/notifications/NotificationList'
import {
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from '@/lib/client/notifications'
import {
  NOTIFICATION_SEVERITIES,
  NOTIFICATION_TYPES,
  NOTIFICATION_TYPE_META,
  type NotificationSeverity,
  type NotificationType,
} from '@/lib/workflow/types'

const SELECT_STYLE: React.CSSProperties = {
  background: 'rgb(var(--color-bg2))',
  border: '1px solid rgb(var(--color-border))',
  color: 'rgb(var(--color-ink))',
  borderRadius: '0.5rem',
  padding: '0.4rem 0.6rem',
  fontSize: '14px',
  cursor: 'pointer',
  minHeight: '2.25rem',
}

const PAGE_SIZE = 20

export default function NotificationsPage() {
  const [page, setPage] = useState(1)
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [type, setType] = useState<NotificationType | ''>('')
  const [severity, setSeverity] = useState<NotificationSeverity | ''>('')

  const key = ['notifications', page, unreadOnly, type, severity] as const
  const { data, isLoading, mutate } = useSWR(key, () =>
    listNotifications({
      page,
      limit: PAGE_SIZE,
      unread: unreadOnly || undefined,
      type: type || undefined,
      severity: severity || undefined,
    }),
  )

  const notifications = data?.data?.items ?? []
  const pagination = data?.data?.pagination
  const error = data?.error ?? null

  const handleMarkRead = useCallback(
    async (id: string) => {
      await markNotificationRead(id)
      void mutate()
    },
    [mutate],
  )

  const handleMarkAll = useCallback(async () => {
    await markAllNotificationsRead()
    void mutate()
  }, [mutate])

  const resetPage = () => setPage(1)

  return (
    <DashboardLayout title="Notifications">
      <PageHeader
        title="Notifications"
        subtitle="Imports, approvals, sender alerts and replies for your account"
        actions={
          <Button variant="secondary" onClick={() => void handleMarkAll()}>
            Mark all read
          </Button>
        }
      />

      <div className="flex flex-wrap items-center gap-2 mb-4">
        <div
          className="flex gap-1 rounded-xl border border-border bg-bg2 p-1 shadow-sm"
          role="group"
          aria-label="Read filter"
        >
          {[
            { label: 'All', value: false },
            { label: 'Unread', value: true },
          ].map((option) => (
            <button
              key={option.label}
              type="button"
              onClick={() => {
                setUnreadOnly(option.value)
                resetPage()
              }}
              aria-pressed={unreadOnly === option.value}
              className={`rounded-lg px-4 py-2 text-sm font-medium transition-colors ${
                unreadOnly === option.value
                  ? 'bg-[#efecff] text-accent'
                  : 'text-muted hover:text-ink'
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>

        <select
          aria-label="Filter by type"
          value={type}
          onChange={(e) => {
            setType(e.target.value as NotificationType | '')
            resetPage()
          }}
          style={SELECT_STYLE}
        >
          <option value="">All types</option>
          {NOTIFICATION_TYPES.map((t) => (
            <option key={t} value={t}>
              {NOTIFICATION_TYPE_META[t].label}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by severity"
          value={severity}
          onChange={(e) => {
            setSeverity(e.target.value as NotificationSeverity | '')
            resetPage()
          }}
          style={SELECT_STYLE}
        >
          <option value="">All severities</option>
          {NOTIFICATION_SEVERITIES.map((s) => (
            <option key={s} value={s}>
              {s.charAt(0) + s.slice(1).toLowerCase()}
            </option>
          ))}
        </select>
      </div>

      <div className="rounded-xl border border-border bg-bg2 overflow-hidden">
        <NotificationList
          notifications={notifications}
          loading={isLoading}
          error={error}
          onMarkRead={(id) => void handleMarkRead(id)}
          emptyTitle={unreadOnly ? 'Nothing unread' : 'No notifications'}
          emptyDescription={
            unreadOnly
              ? 'You are all caught up.'
              : 'Imports, approvals, replies and sender alerts will appear here.'
          }
        />
      </div>

      {pagination && pagination.totalPages > 1 && (
        <div className="mt-4">
          <Pagination
            page={pagination.page}
            totalPages={pagination.totalPages}
            total={pagination.total}
            limit={pagination.limit}
            onChange={setPage}
          />
        </div>
      )}
    </DashboardLayout>
  )
}
