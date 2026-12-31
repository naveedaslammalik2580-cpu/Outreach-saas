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
  /**
   * Set when the identity check itself could not be answered (server or
   * database unavailable), as opposed to answering "signed out". Layouts
   * must show a retry for this instead of redirecting to /login: the
   * session cookie may still be valid, and the edge would bounce /login
   * straight back to /dashboard — the infinite reload loop.
   */
  error: string | null
  /** Re-runs the identity check after an `error`. */
  retry: () => void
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
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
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

  const bootstrap = useCallback(() => {
    const version = authVersion.current
    void getMe().then(({ user: u, error: e }) => {
      if (authVersion.current !== version) return
      setUser(u)
      setError(u ? null : e)
      setLoading(false)
    })
  }, [])

  useEffect(() => {
    bootstrap()
  }, [bootstrap])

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
    setError(null)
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
    setError(null)
  }, [clearCachedData])

  const isAdmin = user?.role === 'ADMIN'

  return (
    <AuthContext.Provider value={{ user, loading, error, retry: () => { setLoading(true); bootstrap() }, login, register, logout, isAdmin }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within AuthProvider')
  return ctx
}
