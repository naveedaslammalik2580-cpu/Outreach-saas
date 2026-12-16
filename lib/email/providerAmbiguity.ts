/**
 * Whether a provider call failed in a way that leaves delivery unknown.
 *
 * A timeout, a reset socket or a network error can happen *after* the provider
 * accepted the message. Such a failure must never trigger a send through the
 * other provider — that is how one person receives the same email twice — and
 * must be recorded as uncertain rather than failed.
 *
 * The same applies to answers that do not prove non-acceptance:
 *   - HTTP 5xx: the provider (or a proxy in front of it) failed while
 *     handling the request; the message may already have been queued.
 *   - HTTP 408: the provider timed out waiting — again, acceptance unknown.
 *   - A 2xx whose body is malformed or carries no message id: the provider
 *     said success but we cannot prove what it accepted, so it counts as
 *     accepted-unknown, never as a clean failure to retry elsewhere.
 *
 * A definite 4xx rejection (validation, auth, rate limit, unknown sender)
 * is the provider stating it did not accept the message; only that may
 * fail over to the other provider.
 */

/**
 * Hard ceiling for one provider HTTP call. Worker/job leases are 2 minutes;
 * a hung provider call must end well inside the lease so the item cannot be
 * reclaimed and resent while the first attempt is still in flight.
 */
export const PROVIDER_TIMEOUT_MS = 30_000

/** AbortSignal that fires after `ms` (default: the provider ceiling). */
export function providerTimeoutSignal(ms: number = PROVIDER_TIMEOUT_MS): AbortSignal {
  return AbortSignal.timeout(ms)
}

/** True when an HTTP status does not prove the provider rejected the send. */
export function isAmbiguousProviderStatus(status: number): boolean {
  return status >= 500 || status === 408
}

export function isAmbiguousProviderError(error: unknown): boolean {
  const text = (error instanceof Error ? `${error.name} ${error.message}` : String(error)).toLowerCase()
  return (
    text.includes('timeout') ||
    text.includes('timed out') ||
    text.includes('timedout') ||
    text.includes('etimedout') ||
    text.includes('econnreset') ||
    text.includes('socket hang up') ||
    text.includes('aborted') ||
    text.includes('aborterror') ||
    text.includes('network') ||
    text.includes('fetch failed') ||
    // A JSON parse failure surfacing from a provider response: if it came
    // from a success body the message was accepted; adapters classify the
    // status first, so a bare SyntaxError here is treated as unknown rather
    // than as permission to resend elsewhere.
    error instanceof SyntaxError
  )
}
