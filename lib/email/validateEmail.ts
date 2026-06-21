import { resolveMx } from 'dns/promises'

export interface ValidationResult {
  valid: boolean
  reason?: string
}

// ─── Format check ─────────────────────────────────────────────────────────────

// RFC 5322-aligned but practical: rejects obvious junk, accepts all real addresses
const EMAIL_REGEX = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*\.[a-zA-Z]{2,}$/

function checkFormat(address: string): ValidationResult {
  if (!address || typeof address !== 'string') {
    return { valid: false, reason: 'Email address is empty or not a string' }
  }
  const trimmed = address.trim()
  if (trimmed.length > 254) {
    return { valid: false, reason: 'Email address exceeds maximum length of 254 characters' }
  }
  if (!EMAIL_REGEX.test(trimmed)) {
    return { valid: false, reason: `"${trimmed}" is not a valid email address format` }
  }
  return { valid: true }
}

// ─── MX cache — domain → { mx: boolean, expiresAt: number } ──────────────────

const TTL_MS = 10 * 60 * 1000 // 10 minutes

interface CacheEntry {
  hasMx: boolean
  expiresAt: number
}

const mxCache = new Map<string, CacheEntry>()

async function domainHasMx(domain: string): Promise<boolean> {
  const now = Date.now()
  const cached = mxCache.get(domain)
  if (cached && cached.expiresAt > now) {
    return cached.hasMx
  }

  try {
    const records = await resolveMx(domain)
    const hasMx = Array.isArray(records) && records.length > 0
    mxCache.set(domain, { hasMx, expiresAt: now + TTL_MS })
    return hasMx
  } catch {
    // NXDOMAIN, ENOTFOUND, ENODATA — domain has no MX record
    mxCache.set(domain, { hasMx: false, expiresAt: now + TTL_MS })
    return false
  }
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Validates an outbound recipient email address.
 * 1. Checks format strictly (regex, max length).
 * 2. Resolves DNS MX record for the domain to confirm it can receive mail.
 *    Results are cached per domain for 10 minutes so bulk sends don't hammer DNS.
 *
 * Returns { valid: true } or { valid: false, reason: string }.
 * Never throws — all errors are returned as invalid results.
 */
export async function validateEmail(address: string): Promise<ValidationResult> {
  const formatResult = checkFormat(address)
  if (!formatResult.valid) return formatResult

  const domain = address.trim().split('@')[1]!.toLowerCase()

  try {
    const hasMx = await domainHasMx(domain)
    if (!hasMx) {
      return {
        valid: false,
        reason: `Domain "${domain}" has no MX records — it cannot receive email`,
      }
    }
    return { valid: true }
  } catch (err) {
    // Unexpected error from DNS layer — fail open so a DNS timeout doesn't block sends
    console.warn('[validateEmail] DNS lookup error for', domain, err)
    return { valid: true }
  }
}

/** Synchronous format-only check (no DNS). Used for fast UI-side pre-checks. */
export function validateEmailFormat(address: string): ValidationResult {
  return checkFormat(address)
}
