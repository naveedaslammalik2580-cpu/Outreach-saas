'use client'

import Link from 'next/link'
import { useAuth } from '@/lib/context/auth-context'

/**
 * The landing page's top-right actions.
 *
 * Signed-out visitors get Sign In (→ /login) and Get Started. A signed-in user
 * who navigated here from the app also gets a way straight back to it; Sign In
 * stays, and middleware forwards an already-signed-in visitor from /login to the
 * dashboard.
 */
export function LandingNavActions() {
  const { user } = useAuth()

  return (
    <div className="flex items-center gap-2 sm:gap-3">
      {user ? (
        <Link
          href="/dashboard"
          className="text-sm font-semibold px-3 sm:px-4 py-2 rounded-lg bg-accent text-white hover:bg-accent2 transition-colors"
        >
          Go to Dashboard
        </Link>
      ) : (
        <>
          <Link
            href="/login"
            className="text-sm font-semibold px-3 sm:px-4 py-2 rounded-lg border border-border text-ink hover:border-accent hover:text-accent transition-colors"
          >
            Sign in
          </Link>
          <Link
            href="/register"
            className="text-sm font-semibold px-3 sm:px-4 py-2 rounded-lg bg-accent text-white hover:bg-accent2 transition-colors"
          >
            Get started free
          </Link>
        </>
      )}
    </div>
  )
}
