'use client'

/**
 * Top-bar notification bell: unread badge plus a dropdown panel.
 *
 * The panel shows the caller's most recent notifications only — admin-facing
 * copies are separate records, so a member's list can never contain another
 * user's notification.
 */
import { useCallback, useId, useState } from 'react'
import Link from 'next/link'
import { createPortal } from 'react-dom'
import { useAnchoredOverlay } from '@/components/ui/useAnchoredOverlay'
import useSWR from 'swr'
import { useAuth } from '@/lib/context/auth-context'
import {
  getUnreadCount,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from '@/lib/client/notifications'
import { NotificationList } from './NotificationList'
import { STATUS_POLLING } from '@/lib/client/polling'

const PANEL_LIMIT = 8

export function NotificationBell() {
  const { user } = useAuth()
  const { open, show, close, triggerRef, panelRef, style } = useAnchoredOverlay(352)
  const panelId = useId()
  const [marking, setMarking] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  // Polled, so the unread badge picks up notifications raised by things that
  // happen outside the browser — an open, a reply, a bounce.
  const { data: countRes, mutate: mutateCount } = useSWR(
    user ? ['notifications-unread', user.id] : null,
    getUnreadCount,
    STATUS_POLLING,
  )
  const unread = countRes?.data?.count ?? 0

  const {
    data: listRes,
    isLoading,
    mutate: mutateList,
  } = useSWR(
    // Only while the panel is open: a closed panel has nothing to show.
    user && open ? ['notifications-panel', user.id] : null,
    () => listNotifications({ limit: PANEL_LIMIT }),
    STATUS_POLLING,
  )

  const notifications = listRes?.data?.items ?? []
  const listError = listRes?.error ?? null

  const handleMarkRead = useCallback(
    async (id: string) => {
      await markNotificationRead(id)
      void mutateList()
      void mutateCount()
    },
    [mutateList, mutateCount],
  )

  const handleMarkAll = useCallback(async () => {
    setMarking(true)
    setActionError(null)
    try {
      const result = await markAllNotificationsRead()
      if (result.error) setActionError(result.error)
      await Promise.all([mutateList(), mutateCount()])
    } catch { setActionError('Could not mark notifications read. Try again.') }
    finally { setMarking(false) }
  }, [mutateList, mutateCount])

  if (!user) return null

  return (
    <div className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => open ? close() : show()}
        aria-label={
          unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'
        }
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? panelId : undefined}
        className="relative flex items-center justify-center w-[44px] h-[44px] rounded-lg text-muted hover:text-ink hover:bg-bg3 transition-colors duration-150"
      >
        <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path
            d="M10 2a5 5 0 0 0-5 5v3.6l-1.3 2.2a.8.8 0 0 0 .7 1.2h11.2a.8.8 0 0 0 .7-1.2L15 10.6V7a5 5 0 0 0-5-5Z"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
          <path d="M8 16a2 2 0 0 0 4 0" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>

        {unread > 0 && (
          <span
            aria-hidden="true"
            className="absolute top-1.5 right-1.5 min-w-[16px] h-[16px] px-1 rounded-full bg-danger text-white text-[9px] font-bold flex items-center justify-center"
          >
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>

      {open && createPortal(
        <div
          data-transient-overlay
          ref={panelRef}
          id={panelId}
          tabIndex={-1}
          style={style}
          role="dialog"
          aria-label="Notifications"
          className="z-notification overflow-hidden rounded-xl border border-border bg-bg2 shadow-xl flex flex-col"
        >
          <div className="flex items-center justify-between shrink-0 gap-2 px-4 py-2.5 border-b border-border">
            <span className="text-sm font-bold text-ink">Notifications</span>
            <button
                type="button"
                disabled={marking || unread === 0}
                onClick={() => void handleMarkAll()}
                className="text-xs text-accent hover:underline"
              >
                {marking ? 'Marking...' : 'Mark all read'}
              </button>
          </div>

          {actionError && <p role="alert" className="px-4 text-xs text-danger">{actionError}</p>}
          <div className="overflow-y-auto min-h-0 flex-1">
            <NotificationList
              notifications={notifications}
              loading={isLoading}
              error={listError}
              onMarkRead={(id) => void handleMarkRead(id)}
              onNavigate={close}
              compact
            />
          </div>

          <Link
            href="/notifications"
            onClick={close}
            className="block shrink-0 px-4 py-2.5 text-center text-xs text-accent hover:underline border-t border-border"
          >
            View all notifications
          </Link>
        </div>, document.body
      )}
    </div>
  )
}
