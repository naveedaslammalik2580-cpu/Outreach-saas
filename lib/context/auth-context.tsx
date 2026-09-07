'use client'

import { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react'
import { login as clientLogin, logout as clientLogout, getMe, type AuthUser } from '@/lib/client/auth'

interface AuthContextValue {
  user: AuthUser | null
  loading: boolean
  login: (email: string, password: string) => Promise<string | null>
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

  useEffect(() => {
    const version = authVersion.current
    getMe().then(({ user: u }) => {
      if (authVersion.current !== version) return
      setUser(u)
      setLoading(false)
    })
  }, [])

  const login = useCallback(async (email: string, password: string): Promise<string | null> => {
    authVersion.current += 1
    const { user: u, error } = await clientLogin(email, password)
    if (error) { setLoading(false); return error }
    setUser(u)
    setLoading(false)
    return null
  }, [])

  const logout = useCallback(async () => {
    authVersion.current += 1
    await clientLogout()
    setUser(null)
  }, [])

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
    const { user: u } = await getMe()
    setUser(u)
  }, [])

  const isAdmin = user?.role === 'ADMIN'

  return (
    <AuthContext.Provider value={{ user, loading, login, logout, isAdmin, devSwitchRole }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within AuthProvider')
  return ctx
}
