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
  'password-reset': { points: 3, durationSec: 900, blockDurationSec: 900 },
  // Invite sending is an email cannon in admin hands: cap it per admin so a
  // compromised admin session cannot flood arbitrary mailboxes.
  invite: { points: 20, durationSec: 3600, blockDurationSec: 3600 },
}

async function consumeDbRateLimit(
  limiterName: string,
  subject: string,
): Promise<RateLimitResult> {
  const config = DB_LIMITER_CONFIGS[limiterName]
  if (!config) {
    return { allowed: false, remainingPoints: 0, msBeforeNext: 60_000 }
  }

  const key = `${limiterName}:${subject}`
  const now = new Date()

  try {
    return await prisma.$transaction(async (tx) => {
      const existing = await tx.rateLimit.findUnique({ where: { key } })

      // Window expired or record doesn't exist — start fresh
      if (!existing || existing.resetAt < now) {
        const resetAt = new Date(now.getTime() + config.durationSec * 1000)
        await tx.rateLimit.upsert({
          where: { key },
          create: { key, points: 1, resetAt },
          update: { points: 1, resetAt },
        })
        return {
          allowed: true,
          remainingPoints: config.points - 1,
          msBeforeNext: 0,
        }
      }

      const msBeforeNext = existing.resetAt.getTime() - now.getTime()

      // Already blocked
      if (existing.points >= config.points) {
        return { allowed: false, remainingPoints: 0, msBeforeNext }
      }

      // Consume one point
      const updated = await tx.rateLimit.update({
        where: { key },
        data: { points: { increment: 1 } },
        select: { points: true },
      })

      const remaining = config.points - updated.points

      // First time hitting the limit: extend resetAt by blockDuration
      if (updated.points >= config.points) {
        await tx.rateLimit.update({
          where: { key },
          data: { resetAt: new Date(now.getTime() + config.blockDurationSec * 1000) },
        })
        return { allowed: true, remainingPoints: 0, msBeforeNext: config.blockDurationSec * 1000 }
      }

      return { allowed: true, remainingPoints: remaining, msBeforeNext }
    })
  } catch (err) {
    console.error(`[rate-limiter:db] key=${key}`, err)
    // Fail open so a DB outage doesn't lock all users out
    return { allowed: true, remainingPoints: 0, msBeforeNext: 0 }
  }
}

// ---------------------------------------------------------------------------

const IN_MEMORY_LIMITERS = {
  api: apiLimiter,
  'email-send': emailSendLimiter,
  webhook: webhookLimiter,
} as const

const DB_LIMITER_NAMES = new Set(Object.keys(DB_LIMITER_CONFIGS))

export type LimiterName = 'auth' | 'api' | 'email-send' | 'webhook' | 'password-reset' | 'invite'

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
