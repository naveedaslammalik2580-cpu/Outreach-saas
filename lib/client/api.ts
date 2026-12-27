import { brandScopedPath, requestBrand } from './brands'
import { API_ROUTES } from '@/lib/api/routes'
import { clientFetch } from './http'

export interface ApiResponse<T> {
  data: T | null
  error: string | null
  /** Machine-readable error code when the server sent one. */
  errorCode?: string | null
}

export interface Pagination {
  page: number
  limit: number
  total: number
  totalPages: number
}

export interface PaginatedResult<T> {
  items: T[]
  pagination: Pagination
}

let _accessToken: string | null = null

export function setAccessToken(token: string | null): void {
  _accessToken = token
}

export function getAccessToken(): string | null {
  return _accessToken
}

interface ServerResponse<T> {
  success: boolean
  data?: T
  error?: string
  code?: string
}

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null
  const match = document.cookie
    .split('; ')
    .find((row) => row.startsWith(name + '='))
  return match ? decodeURIComponent(match.split('=').slice(1).join('=')) : null
}

async function doRequest(
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  path = brandScopedPath(path)
  const brandId = requestBrand()
  if (method.toUpperCase() === 'POST' && brandId && brandId !== 'all' && brandId !== '__none__') {
    const target = path.split('?')[0]
    if (body instanceof FormData && target === '/api/leads/import/preview' && !body.has('brandId')) body.set('brandId', brandId)
    else if (body && typeof body === 'object' && ['/api/leads', '/api/templates', '/api/sender-accounts', '/api/batches', '/api/leads/import/context'].includes(target ?? '')) {
      body = { brandId, ...body }
    }
  }
  // A FormData body must keep the browser's own multipart Content-Type, which
  // carries the boundary. Forcing application/json here would make the server
  // unable to parse an uploaded workbook at all.
  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData

  const headers: Record<string, string> = {}
  if (!isFormData) headers['Content-Type'] = 'application/json'

  const token = _accessToken
  if (token) headers['Authorization'] = `Bearer ${token}`

  const method_upper = method.toUpperCase()
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method_upper)) {
    const csrf = readCookie('csrf_token')
    if (csrf) headers['x-csrf-token'] = csrf
  }

  return clientFetch(path, {
    method,
    headers,
    body: isFormData
      ? (body as FormData)
      : body !== undefined
        ? JSON.stringify(body)
        : undefined,
    credentials: 'include',
  })
}

async function attemptRefresh(): Promise<'ok' | 'expired' | 'unavailable'> {
  try {
    const res = await clientFetch(API_ROUTES.auth.refresh, {
      method: 'POST',
      credentials: 'include',
    })
    // A 5xx (503 when the database would not answer) says nothing about
    // the session; treating it as expiry redirected to /login, where the
    // edge saw the signature-valid cookie and bounced back to /dashboard
    // — the infinite reload loop. Only a definitive refusal is expiry.
    if (!res.ok) return res.status >= 500 ? 'unavailable' : 'expired'
    // Cookie-only refresh: a 200 means fresh httpOnly cookies were set.
    // Clear any in-memory Bearer copy — it is the expired token that just
    // 401'd, and the server prefers a Bearer header over the cookie, so
    // keeping it would shadow the fresh cookie and loop on 401.
    setAccessToken(null)
    return 'ok'
  } catch {
    return 'unavailable'
  }
}

export async function apiRequest<T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<ApiResponse<T>> {
  try {
    let res = await doRequest(method, path, body)

    if (res.status === 401) {
      const refreshed = await attemptRefresh()
      if (refreshed === 'ok') {
        res = await doRequest(method, path, body)
      } else if (refreshed === 'unavailable') {
        return { data: null, error: 'Could not reach the server. Please try again.' }
      } else {
        setAccessToken(null)
        // `?session=expired` tells the edge middleware not to bounce this
        // back to /dashboard on the strength of a signature-valid cookie
        // whose session the database has already ended.
        if (typeof window !== 'undefined') window.location.href = '/login?session=expired'
        return { data: null, error: 'Session expired' }
      }
    }

    const json = (await res.json()) as ServerResponse<T>

    if (!res.ok || json.success === false) {
      return { data: null, error: json.error ?? `Request failed (${res.status})`, errorCode: json.code ?? null }
    }

    return { data: (json.data as T) ?? null, error: null }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Network error'
    return { data: null, error: message }
  }
}
