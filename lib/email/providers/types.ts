export interface ProviderSendOptions {
  to: string
  from: string
  subject: string
  html: string
  text: string
  replyTo?: string
  /** RFC Message-ID minted once by dispatch, without angle brackets. */
  rfcMessageId?: string
  /** Stable request identifier for providers supporting idempotency. */
  idempotencyKey?: string
  /**
   * The token behind this message's `List-Unsubscribe` headers.
   *
   * Header-only: it never appears in the body, which carries no unsubscribe
   * link of its own. Adapters turn it into headers via `listUnsubscribeHeaders`
   * and emit nothing when it is absent.
   */
  unsubscribeToken?: string
}

export interface ProviderSendResult {
  success: boolean
  providerMessageId?: string
  /** Human-readable failure detail. Never classify on this prose. */
  error?: string
  /**
   * Machine-readable failure code; callers classify on this, not on `error`.
   *
   * Known codes: `INVALID_RECIPIENT` and `SUPPRESSED` (permanent),
   * `GMAIL_DISCONNECTED` and `GMAIL_AUTH_EXPIRED` (defer until reconnect),
   * `GMAIL_RATE_LIMITED` (retry after a wait), `GMAIL_DAILY_LIMIT` (defer
   * until the daily quota resets), `GMAIL_TEMPORARY` (pre-dispatch transient:
   * nothing was sent, retry), `PROVIDER_REJECTED` (any other definite
   * rejection) and `PROVIDER_UNCERTAIN` (ambiguous, see below).
   */
  reason?: string
  /** Provider-supplied minimum wait before retrying, when it gave one. */
  retryAfterMs?: number
  /**
   * The call failed without a definite answer (timeout, dropped connection), so
   * the provider may have accepted the message. Never retried elsewhere.
   */
  ambiguous?: boolean
}
