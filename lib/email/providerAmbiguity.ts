/**
 * Whether a provider call failed in a way that leaves delivery unknown.
 *
 * A timeout, a reset socket or a network error can happen *after* the provider
 * accepted the message. Such a failure must never trigger a send through the
 * other provider — that is how one person receives the same email twice — and
 * must be recorded as uncertain rather than failed. A response the provider did
 * return (a 4xx or 5xx) is a definite answer and is not ambiguous.
 */
export function isAmbiguousProviderError(error: unknown): boolean {
  const text = (error instanceof Error ? `${error.name} ${error.message}` : String(error)).toLowerCase()
  return (
    text.includes('timeout') ||
    text.includes('timedout') ||
    text.includes('etimedout') ||
    text.includes('econnreset') ||
    text.includes('socket hang up') ||
    text.includes('aborted') ||
    text.includes('aborterror') ||
    text.includes('network') ||
    text.includes('fetch failed')
  )
}
