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
  error?: string
  /**
   * The call failed without a definite answer (timeout, dropped connection), so
   * the provider may have accepted the message. Never retried elsewhere.
   */
  ambiguous?: boolean
}
