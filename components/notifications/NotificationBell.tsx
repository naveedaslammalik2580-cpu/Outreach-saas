'use client'

/**
 * Top-bar notification bell: unread badge plus a dropdown panel.
 *
 * The panel shows the caller's most recent notifications only — admin-facing
 * copies are separate records, so a member's list can never contain another
 * user's notification.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import useSWR from 'swr'
import { useAuth } from '@/lib/context/auth-context'
import {
  getUnreadCount,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from '@/lib/client/notifications'
import { NotificationList } from './NotificationList'

const PANEL_LIMIT = 8

export function NotificationBell() {
  const { user } = useAuth()
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)

  const { data: countRes, mutate: mutateCount } = useSWR(
    user ? 'notifications-unread' : null,
    getUnreadCount,
  )
  const unread = countRes?.data?.count ?? 0

  const {
    data: listRes,
    isLoading,
    mutate: mutateList,
  } = useSWR(user && open ? 'notifications-panel' : null, () =>
    listNotifications({ limit: PANEL_LIMIT }),
  )

  const notifications = listRes?.data?.items ?? []
  const listError = listRes?.error ?? null

  // Close on outside click and on Escape.
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const handleMarkRead = useCallback(
    async (id: string) => {
      await markNotificationRead(id)
      void mutateList()
      void mutateCount()
    },
    [mutateList, mutateCount],
  )

  const handleMarkAll = useCallback(async () => {
    await markAllNotificationsRead()
    void mutateList()
    void mutateCount()
  }, [mutateList, mutateCount])

  if (!user) return null

  return (
    <div className="relative" ref={containerRef}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={
          unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'
        }
        aria-expanded={open}
        aria-haspopup="true"
        className="relative flex items-center justify-center w-[44px] h-[44px] rounded-lg text-muted hover:text-[#f0f0f8] hover:bg-bg3 transition-colors duration-150"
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

      {open && (
        <div
          role="dialog"
          aria-label="Notifications"
          className="absolute right-0 mt-2 w-[min(22rem,calc(100vw-2rem))] max-h-[70vh] overflow-hidden rounded-xl border border-[#353071] bg-bg2 shadow-2xl z-50 flex flex-col"
        >
          <div className="flex items-center justify-between px-4 py-2.5 border-b border-[rgba(255,255,255,0.07)]">
            <span className="text-[13px] font-bold text-[#F2F1FA]">Notifications</span>
            {unread > 0 && (
              <button
                type="button"
                onClick={() => void handleMarkAll()}
                className="text-[11px] text-accent hover:underline"
              >
                Mark all read
              </button>
            )}
          </div>

          <div className="overflow-y-auto flex-1">
            <NotificationList
              notifications={notifications}
              loading={isLoading}
              error={listError}
              onMarkRead={(id) => void handleMarkRead(id)}
              onNavigate={() => setOpen(false)}
              compact
            />
          </div>

          <Link
            href="/notifications"
            onClick={() => setOpen(false)}
            className="block px-4 py-2.5 text-center text-[11px] text-accent hover:underline border-t border-[rgba(255,255,255,0.07)]"
          >
            View all notifications
          </Link>
        </div>
      )}
    </div>
  )
}
