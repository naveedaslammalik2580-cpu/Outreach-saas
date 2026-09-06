'use client'

/**
 * Development-only mock mode indicator.
 *
 * Renders nothing unless mock mode is active, and mock mode can never be active
 * in a production build (see lib/mock/config.ts). Sits bottom-left so it does
 * not collide with the bottom-right toast stack.
 */
import { useState } from 'react'
import { isMockMode } from '@/lib/mock/config'
import { useAuth } from '@/lib/context/auth-context'

const DEMO_ADMIN_EMAIL = 'ada.admin@example.com'
const DEMO_USER_EMAIL = 'uma.user@example.com'

export function MockModeBanner() {
  const [expanded, setExpanded] = useState(false)
  const { user, devSwitchRole } = useAuth()

  if (!isMockMode()) return null

  return (
    <div className="fixed bottom-4 left-4 z-50 max-w-[calc(100vw-2rem)] font-sans">
      <div className="rounded-xl border border-amber-400/40 bg-[#1a1508]/95 shadow-lg backdrop-blur">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="flex w-full items-center gap-2 px-3 py-2 text-left"
        >
          <span
            aria-hidden="true"
            className="h-2 w-2 shrink-0 rounded-full bg-amber-400"
          />
          <span className="text-[11px] font-semibold uppercase tracking-wider text-amber-300">
            Development Mock Mode
          </span>
          <span className="ml-auto text-[11px] text-amber-200/60">
            {expanded ? '▾' : '▸'}
          </span>
        </button>

        {expanded && (
          <div className="border-t border-amber-400/20 px-3 py-2.5 text-[11px] leading-relaxed text-amber-100/80">
            <p className="mb-2">
              No database, provider or network calls. Data is in memory and resets
              on a full page reload.
            </p>

            <p className="mb-1 text-amber-200/70">
              Signed in as:{' '}
              <span className="font-medium text-amber-100">
                {user ? `${user.name} (${user.role})` : 'nobody'}
              </span>
            </p>

            <div className="mb-2 flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => void devSwitchRole('ADMIN')}
                className="rounded-md border border-amber-400/30 px-2 py-1 text-[11px] text-amber-100 transition-colors hover:bg-amber-400/10"
              >
                Use Admin
              </button>
              <button
                type="button"
                onClick={() => void devSwitchRole('USER')}
                className="rounded-md border border-amber-400/30 px-2 py-1 text-[11px] text-amber-100 transition-colors hover:bg-amber-400/10"
              >
                Use Member
              </button>
            </div>

            <p className="text-amber-200/60">
              Demo sign-in: <code>{DEMO_ADMIN_EMAIL}</code> or{' '}
              <code>{DEMO_USER_EMAIL}</code>, with any password of 8+ characters.
              No password is stored or checked.
            </p>
          </div>
        )}
      </div>
    </div>
  )
}
