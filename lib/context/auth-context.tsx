'use client'

import { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react'
import { useSWRConfig } from 'swr'
import {
  login as clientLogin,
  logout as clientLogout,
  register as clientRegister,
  getMe,
  type AuthUser,
} from '@/lib/client/auth'

interface AuthContextValue {
  user: AuthUser | null
  loading: boolean
  login: (email: string, password: string) => Promise<string | null>
  /**
   * Registers a workspace owner and adopts the resulting session.
   *
   * This has to live here rather than in the page for the same reason `login`
   * does: the server sets the auth cookies, but nothing re-reads them until the
   * provider's one-shot `getMe` effect runs, and that effect has already
   * resolved to `null` by the time the form is submitted. A page that called the
   * client helper directly therefore arrived at `/dashboard` authenticated to
   * the server and anonymous to React, which the route layout renders as an
   * empty screen.
   */
  register: (
    name: string,
    email: string,
    password: string,
    workspaceName: string,
  ) => Promise<string | null>
  logout: () => Promise<void>
  isAdmin: boolean
  /**
   * Development-only: swaps the signed-in demo user between roles so admin and
   * non-admin UI can both be exercised. A no-op unless mock mode is active.
   */
  devSwitchRole: (role: 'ADMIN' | 'USER') => Promise<void>
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null)
  const [loading, setLoading] = useState(true)
  const authVersion = useRef(0)
  const { cache, mutate } = useSWRConfig()

  /**
   * Drops every cached response when the signed-in identity changes.
   *
   * SWR keys are not scoped by user, so without this a role switch or sign-out
   * would leave the previous user's leads, batches and notifications on screen
   * until each key happened to revalidate.
   */
  const clearCachedData = useCallback(() => {
    const store = cache as unknown as { keys?: () => Iterable<string> }
    if (typeof store.keys === 'function') {
      for (const key of Array.from(store.keys())) {
        void mutate(key, undefined, { revalidate: false })
      }
    }
  }, [cache, mutate])

  useEffect(() => {
    const version = authVersion.current
    getMe().then(({ user: u }) => {
      if (authVersion.current !== version) return
      setUser(u)
      setLoading(false)
    })
  }, [])

  /**
   * Re-reads the identity when the tab is looked at again.
   *
   * The bootstrap above runs once per mount, so a tab left open kept rendering
   * whatever was true when it loaded: a role changed from USER to ADMIN showed
   * the old menu until a reload, and a sign-out in another tab left this one
   * looking signed in until something happened to call the API. Both are
   * already enforced on the server — every route re-reads the row — so this
   * only brings the interface back in step with it.
   *
   * Cheap and quiet: one request, only when the tab becomes visible again, and
   * never while it is in the background. The signed-out case hands over to the
   * API client's own redirect rather than routing from here.
   */
  useEffect(() => {
    if (typeof document === 'undefined') return

    const recheck = () => {
      if (document.visibilityState !== 'visible') return
      const version = authVersion.current
      void getMe().then(({ user: u }) => {
        // A login, logout or role switch started after this call must win.
        if (authVersion.current !== version) return
        setUser((previous) => {
          if (previous === null && u === null) return previous
          if (previous && u && previous.id === u.id && previous.role === u.role &&
              previous.name === u.name && previous.emailVerified === u.emailVerified) {
            return previous // nothing changed: no re-render
          }
          if (previous && !u) clearCachedData() // signed out elsewhere
          return u
        })
      })
    }

    document.addEventListener('visibilitychange', recheck)
    window.addEventListener('focus', recheck)
    return () => {
      document.removeEventListener('visibilitychange', recheck)
      window.removeEventListener('focus', recheck)
    }
  }, [clearCachedData])

  const login = useCallback(async (email: string, password: string): Promise<string | null> => {
    authVersion.current += 1
    clearCachedData()
    const { user: u, error } = await clientLogin(email, password)
    if (error) { setLoading(false); return error }
    clearCachedData()
    setUser(u)
    setLoading(false)
    return null
  }, [clearCachedData])

  const register = useCallback(
    async (
      name: string,
      email: string,
      password: string,
      workspaceName: string,
    ): Promise<string | null> => {
      authVersion.current += 1
      clearCachedData()
      const { user: u, error } = await clientRegister(name, email, password, workspaceName)
      if (error || !u) {
        setLoading(false)
        return error ?? 'Registration failed'
      }
      clearCachedData()
      setUser(u)
      setLoading(false)
      return null
    },
    [clearCachedData],
  )

  const logout = useCallback(async () => {
    authVersion.current += 1
    // Clear before and after: nothing from this session may outlive it.
    clearCachedData()
    await clientLogout()
    clearCachedData()
    setUser(null)
  }, [clearCachedData])

  const devSwitchRole = useCallback(async (role: 'ADMIN' | 'USER') => {
    // Inline guard (not isMockMode()) so both reads are the build-time-inlined
    // literals, making this statically false in production. The mock chunk is
    // replaced by a production-only stub at build time; see next.config.js.
    if (
      process.env.NODE_ENV === 'production' ||
      process.env.NEXT_PUBLIC_MOCK_MODE !== 'true'
    ) {
      return
    }
    const { signInAsRole } = await import('@/lib/mock/store')
    authVersion.current += 1
    signInAsRole(role)
    clearCachedData()
    const { user: u } = await getMe()
    setUser(u)
  }, [clearCachedData])

  const isAdmin = user?.role === 'ADMIN'

  return (
    <AuthContext.Provider value={{ user, loading, login, register, logout, isAdmin, devSwitchRole }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within AuthProvider')
  return ctx
}
