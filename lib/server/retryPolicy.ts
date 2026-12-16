/**
 * Which send failures are worth retrying, and how long to wait.
 *
 * The default is *not* to retry. A failure is only retried when it is
 * classified as transient, because retrying a permanent rejection wastes quota
 * and can look like abuse to the provider.
 *
 * An uncertain outcome is never classified here at all — it does not reach this
 * module, because it must be reconciled against the provider rather than
 * retried. See `lib/server/dispatch.ts`.
 */

export interface FailureClassification {
  retryable: boolean
  reason: string
  /** Exponential backoff with a cap, in milliseconds. */
  backoffMs: (attempt: number) => number
}

/** Refusals that will never succeed on a retry. */
const PERMANENT = new Set([
  'LEAD_UNSUBSCRIBED',
  'LEAD_SUPPRESSED',
  'LEAD_BOUNCED',
  'LEAD_COMPLAINED',
  'LEAD_INVALID',
  'LEAD_NOT_FOUND',
  'SENDER_NOT_FOUND',
  'SENDER_NOT_ASSIGNED',
  'SENDER_INACTIVE',
  'WORKSPACE_NOT_FOUND',
  'DELIVERY_DISABLED',
])

/**
 * Provider conditions that clear on their own.
 *
 * Kept narrow on purpose: anything unrecognised is treated as permanent, so a
 * new provider error cannot silently cause an unbounded retry loop.
 */
const TRANSIENT_PATTERNS = [
  /rate.?limit/i,
  /too many requests/i,
  /\b429\b/,
  /\b5\d{2}\b/,
  /temporarily unavailable/i,
  /service unavailable/i,
  /internal server error/i,
  /try again/i,
]

const BASE_BACKOFF_MS = 60_000
const MAX_BACKOFF_MS = 60 * 60 * 1000

function exponential(attempt: number): number {
  const raw = BASE_BACKOFF_MS * 2 ** Math.max(0, attempt - 1)
  const capped = Math.min(raw, MAX_BACKOFF_MS)
  // Jitter spreads retries so a burst of failures does not resynchronise.
  return Math.round(capped * (0.75 + Math.random() * 0.5))
}

export function classifyFailure(reason?: string, error?: string): FailureClassification {
  const label = reason ?? 'UNKNOWN'

  if (reason && PERMANENT.has(reason)) {
    return { retryable: false, reason: label, backoffMs: exponential }
  }

  // The threshold is not a failure — the item waits for capacity rather than
  // consuming a retry attempt.
  if (reason === 'SENDER_THRESHOLD_REACHED' || reason === 'CAMPAIGN_DAILY_LIMIT_REACHED') {
    return { retryable: true, reason: label, backoffMs: () => 15 * 60 * 1000 }
  }

  const text = `${reason ?? ''} ${error ?? ''}`
  if (TRANSIENT_PATTERNS.some((pattern) => pattern.test(text))) {
    return { retryable: true, reason: label, backoffMs: exponential }
  }

  return { retryable: false, reason: label, backoffMs: exponential }
}
