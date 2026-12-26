/**
 * Which send failures are worth retrying, and how long to wait.
 *
 * The default is *not* to retry. A failure is only retried when it is
 * classified as transient, because retrying a permanent rejection wastes quota
 * and can look like abuse to the provider.
 *
 * Classification is on the structured reason code dispatch returns, not on
 * error prose. The prose patterns at the bottom are only a fallback for
 * legacy/unstructured failures that carry no specific code.
 *
 * An uncertain outcome is never classified here at all — it does not reach this
 * module, because it must be reconciled against the provider rather than
 * retried. See `lib/server/dispatch.ts`. `PROVIDER_UNCERTAIN` is still guarded
 * below so that, if it ever did arrive, prose matching could not make it
 * retryable.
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
  // Structured provider/pre-send codes: the address itself is the problem.
  'INVALID_RECIPIENT',
  'SUPPRESSED',
])

/**
 * Conditions that clear on their own after a wait, so the attempt is worth
 * retrying (with a fresh idempotency key) once the backoff elapses.
 *
 * `PREVIOUS_ATTEMPT_FAILED` is a replay of a log whose original failure reason
 * was not stored. The provider definitively rejected that attempt, so a new
 * attempt cannot duplicate it; it is retryable, and the new attempt's own
 * structured reason then decides whether any further retry happens.
 */
const RETRYABLE_CODES = new Set([
  'GMAIL_RATE_LIMITED',
  'GMAIL_TEMPORARY',
  'PREVIOUS_ATTEMPT_FAILED',
])

/**
 * Deferral conditions: not retryable *as a failure*, because consuming retry
 * attempts (or failing the step) is wrong while the condition lasts — a
 * disconnected/expired mailbox needs a human to reconnect, a daily limit
 * needs the quota reset, and a sender threshold needs capacity to free up.
 *
 * These return `retryable: false` with the reason preserved; the worker
 * special-cases them by reason and defers the work item without consuming an
 * attempt. The backoff here is only a fallback hint for a caller that does
 * not special-case them.
 */
const DEFER_CODES = new Set([
  'GMAIL_DISCONNECTED',
  'GMAIL_AUTH_EXPIRED',
  'GMAIL_DAILY_LIMIT',
  'SENDER_THRESHOLD_REACHED',
])

/**
 * Provider conditions that clear on their own.
 *
 * Kept narrow on purpose: anything unrecognised is treated as permanent, so a
 * new provider error cannot silently cause an unbounded retry loop. This is a
 * fallback for failures without a specific structured code (for example a
 * legacy `PROVIDER_REJECTED` whose error text still says "HTTP 429"); the
 * structured pipeline reports those as `GMAIL_RATE_LIMITED` instead.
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
/** A rate-limited mailbox is never retried sooner than this. */
const RATE_LIMIT_MIN_BACKOFF_MS = 5 * 60 * 1000
const DEFER_BACKOFF_MS = 15 * 60 * 1000

function exponential(attempt: number): number {
  const raw = BASE_BACKOFF_MS * 2 ** Math.max(0, attempt - 1)
  const capped = Math.min(raw, MAX_BACKOFF_MS)
  // Jitter spreads retries so a burst of failures does not resynchronise.
  return Math.round(capped * (0.75 + Math.random() * 0.5))
}

export function classifyFailure(
  reason?: string,
  error?: string,
  retryAfterMs?: number,
): FailureClassification {
  const label = reason ?? 'UNKNOWN'

  if (reason && PERMANENT.has(reason)) {
    return { retryable: false, reason: label, backoffMs: exponential }
  }

  // Uncertain must be reconciled, never retried — whatever the prose says.
  if (reason === 'PROVIDER_UNCERTAIN') {
    return { retryable: false, reason: label, backoffMs: exponential }
  }

  // Deferral is the worker's decision, made on the preserved reason; it is
  // not a retryable failure and must not consume an attempt.
  if (reason && DEFER_CODES.has(reason)) {
    return { retryable: false, reason: label, backoffMs: () => DEFER_BACKOFF_MS }
  }

  if (reason && RETRYABLE_CODES.has(reason)) {
    if (reason === 'GMAIL_RATE_LIMITED') {
      // Honour the provider's own wait when it gave one, never go below the
      // rate-limit floor, and still grow with attempts.
      const floor = Math.max(RATE_LIMIT_MIN_BACKOFF_MS, retryAfterMs ?? 0)
      return {
        retryable: true,
        reason: label,
        backoffMs: (attempt) => Math.max(floor, exponential(attempt)),
      }
    }
    return { retryable: true, reason: label, backoffMs: exponential }
  }

  // Legacy fallback: no specific code, so the error prose is all there is.
  // This also covers a legacy PROVIDER_REJECTED that was really a 429/5xx;
  // a structured PROVIDER_REJECTED with no transient prose is permanent.
  const text = `${reason ?? ''} ${error ?? ''}`
  if (TRANSIENT_PATTERNS.some((pattern) => pattern.test(text))) {
    return { retryable: true, reason: label, backoffMs: exponential }
  }

  // Includes PROVIDER_REJECTED: any other definite rejection is permanent.
  return { retryable: false, reason: label, backoffMs: exponential }
}
