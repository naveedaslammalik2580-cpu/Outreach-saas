'use client'

import Link from 'next/link'
import { useAuth } from '@/lib/context/auth-context'

export function LandingNavActions() {
  const { user } = useAuth()

  return (
    <div className="tm-access">
      {user ? (
        <Link href="/dashboard"><span>Go to </span>Dashboard</Link>
      ) : (
        <>
          <Link href="/login">Sign in</Link>
          <Link href="/register">Get started<span> free</span></Link>
        </>
      )}
    </div>
  )
}
