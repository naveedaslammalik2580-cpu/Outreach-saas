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
  // No accessToken: login/register/refresh are cookie-only (httpOnly), so
  // the token is never readable by page JavaScript.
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
    // Cookie-only session; drop any stale in-memory Bearer copy.
    setAccessToken(null)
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
  }
}

/**
 * A single shared refresh, however many callers ask at once.
 *
 * Refresh rotates the token: the first request consumes it and issues a new
 * pair, and any other request still holding the old one necessarily loses. That
 * happens constantly — React's development double-invoke fires the auth
 * bootstrap twice, and a dashboard mounting several hooks 401s in parallel — so
 * the fix is to make concurrent callers await one in-flight call instead of
 * racing each other for a credential only one of them can spend.
 *
 * The promise is cleared as soon as it settles, so the next genuine expiry
 * starts a fresh rotation rather than replaying a stale result.
 */
let inFlightRefresh: Promise<Response> | null = null

function refreshOnce(): Promise<Response> {
  if (!inFlightRefresh) {
    inFlightRefresh = clientFetch(API_ROUTES.auth.refresh, {
      method: 'POST',
      credentials: 'include',
    }).finally(() => {
      inFlightRefresh = null
    })
  }
  // Each caller reads its own copy: a Response body can only be consumed once.
  return inFlightRefresh.then((res) => res.clone())
}

export async function refreshToken(): Promise<{ ok: boolean; error: string | null }> {
  try {
    const res = await refreshOnce()
    const json = (await res.json()) as ApiError
    if (!res.ok) return { ok: false, error: json.error ?? 'Refresh failed' }
    // Cookie-only refresh: a 200 means fresh httpOnly cookies were set.
    // Clear any stale in-memory Bearer copy so it cannot shadow the cookie.
    setAccessToken(null)
    return { ok: true, error: null }
  } catch {
    return { ok: false, error: 'Network error' }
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
        const refreshed = await refreshOnce()
        if (refreshed.ok) {
          // Fresh cookies are set; clear the stale Bearer copy and retry.
          setAccessToken(null)
          return getMe()
        }
        // A refresh that failed because the server could not answer (503
        // database unavailable, or any 5xx) is not a signed-out user.
        // Reporting it as one sent the dashboard to /login, where the edge
        // saw the still-valid cookie and bounced straight back — the
        // infinite reload loop. Surface it as an error instead, so the
        // layout can show a retry rather than redirecting.
        if (refreshed.status >= 500) {
          return { user: null, error: 'Could not reach the server. Please try again.' }
        }
        return { user: null, error: null }
      }
      if (res.status >= 500) {
        return { user: null, error: 'Could not reach the server. Please try again.' }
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
    // Cookie-only session; drop any stale in-memory Bearer copy.
    setAccessToken(null)
    return { user: json.user, error: null }
  } catch {
    return { user: null, error: 'Network error' }
  }
}
