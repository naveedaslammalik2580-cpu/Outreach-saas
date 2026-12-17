'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { useAuth } from '@/lib/context/auth-context'
import { Spinner } from '@/components/ui/Spinner'

export default function DashboardRouteLayout({ children }: { children: React.ReactNode }) {
  const { user, loading, error, retry } = useAuth()
  const router = useRouter()

  useEffect(() => {
    // Only a definitive "signed out" redirects. An unanswered identity
    // check (error) must not: the cookie may still be valid, and the edge
    // would bounce /login straight back here — the infinite reload loop.
    // `?session=expired` stops that bounce when the session really is dead
    // but the cookie's signature still looks alive to the edge.
    if (!loading && !user && !error) router.replace('/login?session=expired')
  }, [user, loading, error, router])

  if (loading) {
    return (
      <div className="min-h-screen bg-bg flex items-center justify-center">
        <Spinner size="lg" className="text-accent" />
      </div>
    )
  }

  if (!user && error) {
    return (
      <div className="min-h-screen bg-bg flex items-center justify-center px-4">
        <div role="alert" className="flex items-center gap-3 text-sm text-muted">
          <span className="text-danger">{error}</span>
          <button type="button" className="underline hover:text-ink" onClick={retry}>Retry</button>
        </div>
      </div>
    )
  }

  if (!user) return null

  return <>{children}</>
}
