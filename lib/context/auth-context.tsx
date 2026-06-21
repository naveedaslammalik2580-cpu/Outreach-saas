'use client'

import { createContext, useContext, useEffect, useState, useCallback } from 'react'
import { login as clientLogin, logout as clientLogout, getMe, type AuthUser } from '@/lib/client/auth'

interface AuthContextValue {
  user: AuthUser | null
  loading: boolean
  login: (email: string, password: string) => Promise<string | null>
  logout: () => Promise<void>
  isAdmin: boolean
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    getMe().then(({ user: u }) => {
      setUser(u)
      setLoading(false)
    })
  }, [])

  const login = useCallback(async (email: string, password: string): Promise<string | null> => {
    const { user: u, error } = await clientLogin(email, password)
    if (error) return error
    setUser(u)
    return null
  }, [])

  const logout = useCallback(async () => {
    setUser(null)
    await clientLogout()
  }, [])

  const isAdmin = user?.role === 'ADMIN'

  return (
    <AuthContext.Provider value={{ user, loading, login, logout, isAdmin }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within AuthProvider')
  return ctx
}
