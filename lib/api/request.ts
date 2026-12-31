import { randomUUID } from 'crypto'
import type { NextRequest } from 'next/server'

/**
 * Client IP extraction that does not trust client-supplied headers by default.
 *
 * `X-Forwarded-For` / `X-Real-IP` are just request headers: unless the
 * deployment's proxy strips or overwrites them, anyone can put any value in
 * them and walk straight past every IP-keyed rate limit (auth, password
 * reset, webhook). They are therefore honoured only when the operator says
 * what sits in front of the app, via `TRUSTED_PROXY`:
 *
 *   unset / "none" / "false"  Trust nothing. Returns "unknown" (one shared
 *                             bucket) unless a platform header below applies.
 *                             Per-email auth buckets still protect accounts.
 *   "vercel"                  Trust `x-vercel-forwarded-for`, which Vercel's
 *                             edge sets itself and clients cannot spoof.
 *                             Also auto-detected when Vercel sets `VERCEL=1`.
 *   "cloudflare"              Trust `cf-connecting-ip`, set by Cloudflare.
 *   "<n>" (e.g. "1")          n trusted proxies in front of the app append to
 *                             `X-Forwarded-For`; the client is the entry n
 *                             places from the right. Anything a client
 *                             prepends sits further left and is ignored.
 *   "true"                    Legacy behaviour: first `X-Forwarded-For`
 *                             entry. Only safe when the proxy overwrites the
 *                             header outright.
 *
 * The returned value is validated as an IP literal; anything else becomes
 * "unknown" so a junk header cannot mint unlimited rate-limit buckets.
 */
const IP_LITERAL = /^[0-9a-fA-F:.]{3,45}$/

function asIp(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  if (!trimmed || !IP_LITERAL.test(trimmed)) return null
  // A v4 literal must look like one; bare hex/colon strings are v6-ish only
  // when they contain a colon.
  if (!trimmed.includes(':') && !/^\d{1,3}(\.\d{1,3}){3}$/.test(trimmed)) return null
  return trimmed
}

export function getClientIp(request: NextRequest): string {
  const mode = (process.env.TRUSTED_PROXY ?? '').trim().toLowerCase()

  if (mode === 'vercel' || (mode === '' && process.env.VERCEL === '1')) {
    return (
      asIp(request.headers.get('x-vercel-forwarded-for')?.split(',')[0]) ??
      asIp(request.headers.get('x-forwarded-for')?.split(',')[0]) ??
      'unknown'
    )
  }

  if (mode === 'cloudflare') {
    return asIp(request.headers.get('cf-connecting-ip')) ?? 'unknown'
  }

  if (mode === 'true') {
    return (
      asIp(request.headers.get('x-forwarded-for')?.split(',')[0]) ??
      asIp(request.headers.get('x-real-ip')) ??
      'unknown'
    )
  }

  if (/^\d+$/.test(mode)) {
    const hops = Number.parseInt(mode, 10)
    const entries = (request.headers.get('x-forwarded-for') ?? '')
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean)
    if (hops >= 1 && entries.length >= hops) {
      return asIp(entries[entries.length - hops]) ?? 'unknown'
    }
    return 'unknown'
  }

  // Default: forwarding headers are client-supplied and prove nothing.
  return 'unknown'
}

// L-06: request correlation ID — honour an upstream X-Request-ID if present
// (e.g. from Azure Front Door), otherwise generate a fresh UUID.
export function getOrCreateRequestId(request: NextRequest): string {
  return request.headers.get('x-request-id') ?? randomUUID()
}

/** Shared bounds for the leads, senders and templates lists. */
export function listPagination(params: URLSearchParams) {
  const page = Math.max(1, parseInt(params.get('page') ?? '1') || 1)
  const limit = Math.min(100, Math.max(1, parseInt(params.get('limit') ?? '20') || 20))
  return { page, limit, skip: (page - 1) * limit }
}
