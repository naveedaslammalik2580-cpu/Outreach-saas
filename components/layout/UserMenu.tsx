'use client'

import { useId, useState } from 'react'
import { createPortal } from 'react-dom'
import { useRouter } from 'next/navigation'
import { useAuth } from '@/lib/context/auth-context'
import { useAnchoredOverlay } from '@/components/ui/useAnchoredOverlay'

/** "Ada Lovelace" → "AL". */
function initialsOf(name: string | undefined): string {
  if (!name) return '?'
  return name
    .split(' ')
    .filter(Boolean)
    .map((part) => part[0])
    .join('')
    .toUpperCase()
    .slice(0, 2) || '?'
}

/**
 * The signed-in user's avatar and account menu, top right of every dashboard page.
 *
 * Holds the account details and sign-out that used to sit at the bottom of the
 * sidebar. Identical for every role: it reads only the current session.
 * Outside clicks, Escape and navigation close it (via `useAnchoredOverlay`, the
 * same behaviour as the notification panel).
 */
export function UserMenu() {
  const { user, logout } = useAuth()
  const router = useRouter()
  const { open, show, close, triggerRef, panelRef, style } = useAnchoredOverlay(240)
  const menuId = useId()
  const [signingOut, setSigningOut] = useState(false)

  if (!user) return null

  const handleSignOut = async () => {
    setSigningOut(true)
    try {
      await logout()
    } finally {
      setSigningOut(false)
      router.replace('/login')
    }
  }

  return (
    <div className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => (open ? close() : show())}
        aria-label={`Account menu for ${user.name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        className="w-9 h-9 rounded-full bg-accent/20 border border-accent/40 flex items-center justify-center text-accent text-[11px] font-bold shrink-0 hover:bg-accent/30 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent transition-colors"
      >
        <span aria-hidden="true">{initialsOf(user.name)}</span>
      </button>

      {open && createPortal(
        <div
          data-transient-overlay
          ref={panelRef}
          id={menuId}
          tabIndex={-1}
          style={style}
          role="menu"
          aria-label="Account"
          className="z-notification overflow-hidden rounded-xl border border-border bg-bg2 shadow-xl"
        >
          <div className="px-4 py-3 border-b border-border" role="none">
            <p className="text-[13px] font-semibold text-ink truncate" data-testid="user-menu-name">{user.name}</p>
            <p className="text-[11px] text-muted font-mono truncate" data-testid="user-menu-email">{user.email}</p>
          </div>
          <div className="p-1.5" role="none">
            <button
              type="button"
              role="menuitem"
              disabled={signingOut}
              onClick={() => void handleSignOut()}
              className="w-full text-left px-3 py-2 rounded-lg text-[13px] text-ink hover:bg-bg3 hover:text-danger disabled:opacity-60 min-h-[40px]"
            >
              {signingOut ? 'Signing out…' : 'Sign out'}
            </button>
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
}
