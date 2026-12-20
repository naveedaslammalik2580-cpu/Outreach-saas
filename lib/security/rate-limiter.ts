import crypto from 'crypto'
import { RateLimiterMemory, RateLimiterRes } from 'rate-limiter-flexible'
import { prisma } from '@/lib/db/client'

// ---------------------------------------------------------------------------
// In-memory limiters — high-throughput, non-security-critical paths.
// These are acceptable as in-memory because a single blocked request is not
// a security regression (the api/webhook limiters protect server resources,
// not credentials), and the short windows mean cross-instance skew is tolerable.
// ---------------------------------------------------------------------------

const apiLimiter = new RateLimiterMemory({
  points: 120,
  duration: 60,
  blockDuration: 60,
})

const emailSendLimiter = new RateLimiterMemory({
  points: 5,
  duration: 60,
  blockDuration: 120,
})

const webhookLimiter = new RateLimiterMemory({
  points: 60,
  duration: 60,
  blockDuration: 60,
})

// ---------------------------------------------------------------------------
// DB-backed limiters — security-critical paths (auth, password-reset).
// H-02: in-memory limiters don't survive across Azure App Service instances;
// credential-stuffing attacks would bypass per-process counters entirely.
// These use the RateLimit Prisma model so state is shared across all instances.
// ---------------------------------------------------------------------------

type DbLimiterConfig = {
  points: number
  durationSec: number
  blockDurationSec: number
}

const DB_LIMITER_CONFIGS: Record<string, DbLimiterConfig> = {
  auth: { points: 10, durationSec: 60, blockDurationSec: 300 },
  // Per-account companion to the per-IP `auth` bucket: credential stuffing
  // against one account from many IPs (or behind an untrusted-proxy setup
  // where every client shares the "unknown" IP bucket) is still capped.
  'auth-email': { points: 10, durationSec: 60, blockDurationSec: 300 },
  'password-reset': { points: 3, durationSec: 900, blockDurationSec: 900 },
  // Per-account companion: stops reset-email bombing of one mailbox from
  // rotating IPs. Keyed by the submitted address whether or not it is
  // registered, so a 429 reveals nothing about account existence.
  'password-reset-email': { points: 3, durationSec: 900, blockDurationSec: 900 },
  // Invite sending is an email cannon in admin hands: cap it per admin so a
  // compromised admin session cannot flood arbitrary mailboxes.
  invite: { points: 20, durationSec: 3600, blockDurationSec: 3600 },
  // Public contact form: an unauthenticated email cannon if uncapped.
  contact: { points: 5, durationSec: 3600, blockDurationSec: 3600 },
  'contact-email': { points: 5, durationSec: 3600, blockDurationSec: 3600 },
}

/**
 * Rate-limit subject for an email address: normalized, then hashed so the
 * RateLimit table never accumulates plaintext addresses (including addresses
 * of people who have no account and merely had one typed at them).
 */
export function rateLimitEmailSubject(email: string): string {
  return crypto.createHash('sha256').update(email.trim().toLowerCase()).digest('hex')
}

type RateLimitRow = { points: number; resetAt: Date }

async function consumeDbRateLimit(
  limiterName: string,
  subject: string,
): Promise<RateLimitResult> {
  const config = DB_LIMITER_CONFIGS[limiterName]
  if (!config) {
    return { allowed: false, remainingPoints: 0, msBeforeNext: 60_000 }
  }

  const key = `${limiterName}:${subject}`

  try {
    // One atomic upsert does the whole read-check-increment. The previous
    // findUnique-then-update inside a transaction was not atomic under
    // READ COMMITTED: concurrent requests read the same points value and
    // each concluded it was under the limit. Here Postgres serializes on
    // the row (insert, or the ON CONFLICT update lock), so every caller
    // sees the true post-increment count.
    //
    // Semantics, matching the old limiter:
    //   * no row, or window expired  -> fresh window, points = 1, allowed;
    //   * inside the window          -> points + 1; allowed while the new
    //     count is <= the limit;
    //   * the increment that reaches the limit extends resetAt by the block
    //     duration (exactly one caller can cross that equality, because
    //     increments are serialized);
    //   * further attempts while blocked still increment (they are attempts)
    //     but do NOT extend resetAt, so an attacker cannot keep a victim's
    //     per-email bucket blocked forever by hammering it.
    const rows = await prisma.$queryRaw<RateLimitRow[]>`
      INSERT INTO "RateLimit" ("key", "points", "resetAt", "updatedAt")
      VALUES (${key}, 1, now() + make_interval(secs => ${config.durationSec}::double precision), now())
      ON CONFLICT ("key") DO UPDATE SET
        "points" = CASE
          WHEN "RateLimit"."resetAt" <= now() THEN 1
          ELSE "RateLimit"."points" + 1
        END,
        "resetAt" = CASE
          WHEN "RateLimit"."resetAt" <= now()
            THEN now() + make_interval(secs => ${config.durationSec}::double precision)
          WHEN "RateLimit"."points" + 1 = ${config.points}
            THEN now() + make_interval(secs => ${config.blockDurationSec}::double precision)
          ELSE "RateLimit"."resetAt"
        END,
        "updatedAt" = now()
      RETURNING "points", "resetAt"
    `
    const row = rows[0]
    if (!row) throw new Error('rate-limit upsert returned no row')

    const allowed = row.points <= config.points
    return {
      allowed,
      remainingPoints: Math.max(0, config.points - row.points),
      msBeforeNext: allowed
        ? 0
        : Math.max(0, new Date(row.resetAt).getTime() - Date.now()),
    }
  } catch (err) {
    console.error(`[rate-limiter:db] key=${key}`, err)
    // Fail CLOSED. Every DB-backed limiter guards credentials or outbound
    // mail; the old fail-open meant a database hiccup (or an attacker who
    // could induce one) removed the auth limit entirely. A brief 429 during
    // an outage is the safer failure, and login already answers 503 when
    // the database cannot be read at all.
    return { allowed: false, remainingPoints: 0, msBeforeNext: 60_000 }
  }
}

// ---------------------------------------------------------------------------

const IN_MEMORY_LIMITERS = {
  api: apiLimiter,
  'email-send': emailSendLimiter,
  webhook: webhookLimiter,
} as const

const DB_LIMITER_NAMES = new Set(Object.keys(DB_LIMITER_CONFIGS))

export type LimiterName =
  | 'auth'
  | 'auth-email'
  | 'api'
  | 'email-send'
  | 'webhook'
  | 'password-reset'
  | 'password-reset-email'
  | 'invite'
  | 'contact'
  | 'contact-email'

export interface RateLimitResult {
  allowed: boolean
  remainingPoints: number
  msBeforeNext: number
}

export async function consumeRateLimit(name: LimiterName, key: string): Promise<RateLimitResult> {
  if (DB_LIMITER_NAMES.has(name)) {
    return consumeDbRateLimit(name, key)
  }

  const limiter = IN_MEMORY_LIMITERS[name as keyof typeof IN_MEMORY_LIMITERS]
  if (!limiter) {
    return { allowed: false, remainingPoints: 0, msBeforeNext: 60_000 }
  }

  try {
    const res = await limiter.consume(key)
    return {
      allowed: true,
      remainingPoints: res.remainingPoints,
      msBeforeNext: res.msBeforeNext,
    }
  } catch (err) {
    if (err instanceof RateLimiterRes) {
      return {
        allowed: false,
        remainingPoints: 0,
        msBeforeNext: err.msBeforeNext,
      }
    }
    return { allowed: false, remainingPoints: 0, msBeforeNext: 60_000 }
  }
}
