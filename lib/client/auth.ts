import { API_ROUTES } from '@/lib/api/routes'
import { clientFetch } from './http'
import { setAccessToken, getAccessToken } from './api'

export interface AuthUser {
  id: string
  name: string
  email: string
  workspaceId: string
  role: string
  emailVerified: boolean
}

interface LoginResponse {
  user: AuthUser
  accessToken: string
}

interface ApiError {
  error?: string
}

export async function login(
  email: string,
  password: string,
): Promise<{ user: AuthUser | null; error: string | null }> {
  try {
    const res = await clientFetch(API_ROUTES.auth.login, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
      credentials: 'include',
    })
    const json = (await res.json()) as LoginResponse & ApiError
    if (!res.ok) return { user: null, error: json.error ?? 'Login failed' }
    setAccessToken(json.accessToken)
    return { user: json.user, error: null }
  } catch {
    return { user: null, error: 'Network error' }
  }
}

export async function logout(): Promise<void> {
  try {
    const token = getAccessToken()
    await clientFetch(API_ROUTES.auth.logout, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      credentials: 'include',
    })
  } catch {
    // ignore
  } finally {
    setAccessToken(null)
    if (typeof window !== 'undefined') window.location.href = '/login'
  }
}

export async function refreshToken(): Promise<{ accessToken: string | null; error: string | null }> {
  try {
    const res = await clientFetch(API_ROUTES.auth.refresh, {
      method: 'POST',
      credentials: 'include',
    })
    const json = (await res.json()) as { accessToken?: string } & ApiError
    if (!res.ok) return { accessToken: null, error: json.error ?? 'Refresh failed' }
    if (json.accessToken) setAccessToken(json.accessToken)
    return { accessToken: json.accessToken ?? null, error: null }
  } catch {
    return { accessToken: null, error: 'Network error' }
  }
}

export async function getMe(): Promise<{ user: AuthUser | null; error: string | null }> {
  try {
    const token = getAccessToken()
    const headers: Record<string, string> = {}
    if (token) headers['Authorization'] = `Bearer ${token}`

    const res = await clientFetch(API_ROUTES.auth.me, {
      headers,
      credentials: 'include',
    })
    if (!res.ok) {
      if (res.status === 401) {
        const refreshed = await clientFetch(API_ROUTES.auth.refresh, {
          method: 'POST',
          credentials: 'include',
        })
        if (refreshed.ok) {
          const refreshJson = (await refreshed.json()) as { accessToken?: string }
          if (refreshJson.accessToken) {
            setAccessToken(refreshJson.accessToken)
            return getMe()
          }
        }
      }
      return { user: null, error: null }
    }
    const json = (await res.json()) as { user?: AuthUser } & ApiError
    return { user: json.user ?? null, error: null }
  } catch {
    return { user: null, error: 'Network error' }
  }
}

export async function forgotPassword(
  email: string,
): Promise<{ message: string; resetUrl: string | null; error: string | null }> {
  try {
    const res = await clientFetch(API_ROUTES.auth.forgotPassword, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
      credentials: 'include',
    })
    const json = (await res.json()) as { message?: string; resetUrl?: string | null; error?: string }
    if (!res.ok) return { message: '', resetUrl: null, error: json.error ?? 'Request failed' }
    return { message: json.message ?? '', resetUrl: json.resetUrl ?? null, error: null }
  } catch {
    return { message: '', resetUrl: null, error: 'Network error' }
  }
}

export async function resetPassword(
  token: string,
  newPassword: string,
): Promise<{ message: string | null; error: string | null }> {
  try {
    const res = await clientFetch(API_ROUTES.auth.resetPassword, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, newPassword }),
      credentials: 'include',
    })
    const json = (await res.json()) as { message?: string; error?: string }
    if (!res.ok) return { message: null, error: json.error ?? 'Request failed' }
    return { message: json.message ?? 'Password reset successful', error: null }
  } catch {
    return { message: null, error: 'Network error' }
  }
}

export async function register(
  name: string,
  email: string,
  password: string,
  workspaceName: string,
): Promise<{ user: AuthUser | null; error: string | null }> {
  try {
    const res = await clientFetch(API_ROUTES.auth.register, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, email, password, workspaceName }),
      credentials: 'include',
    })
    const json = (await res.json()) as LoginResponse & ApiError
    if (!res.ok) return { user: null, error: json.error ?? 'Registration failed' }
    setAccessToken(json.accessToken)
    return { user: json.user, error: null }
  } catch {
    return { user: null, error: 'Network error' }
  }
}
