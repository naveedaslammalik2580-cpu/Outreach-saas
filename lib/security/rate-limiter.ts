import { RateLimiterMemory, RateLimiterRes } from 'rate-limiter-flexible'

const authLimiter = new RateLimiterMemory({
  points: 10,
  duration: 60,
  blockDuration: 300,
})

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

const passwordResetLimiter = new RateLimiterMemory({
  points: 3,
  duration: 900,
  blockDuration: 900,
})

const limiters = {
  auth: authLimiter,
  api: apiLimiter,
  'email-send': emailSendLimiter,
  webhook: webhookLimiter,
  'password-reset': passwordResetLimiter,
} as const

export type LimiterName = keyof typeof limiters

export interface RateLimitResult {
  allowed: boolean
  remainingPoints: number
  msBeforeNext: number
}

export async function consumeRateLimit(name: LimiterName, key: string): Promise<RateLimitResult> {
  try {
    const res = await limiters[name].consume(key)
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
    return { allowed: false, remainingPoints: 0, msBeforeNext: 60000 }
  }
}
