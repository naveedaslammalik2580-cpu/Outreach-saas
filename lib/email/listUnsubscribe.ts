/**
 * The `List-Unsubscribe` pair, per RFC 2369 and RFC 8058.
 *
 * These are headers, not body content. Nothing here is visible to a reader —
 * the client reads them and offers its own control, which is why Gmail shows an
 * "Unsubscribe" button next to the sender name on some messages and not others.
 * The visible footer was deliberately removed from outbound mail; this is the
 * invisible replacement, and it must never put a link back into the body.
 *
 * `List-Unsubscribe-Post: List-Unsubscribe=One-Click` is the RFC 8058 half. It
 * promises the receiving client that it may unsubscribe on the reader's behalf
 * with a single `POST` and no confirmation page — which is why `/api/unsubscribe`
 * answers POST as well as GET. Advertising one-click without honouring the POST
 * is worse than not advertising it at all: the mailbox provider records the
 * failure against the sending domain.
 *
 * Both headers are emitted or neither is.
 */

export interface ListUnsubscribeHeaders {
  'List-Unsubscribe': string
  'List-Unsubscribe-Post': string
}

/**
 * The headers for one message, or null when they cannot be built honestly.
 *
 * Returns null when `NEXT_PUBLIC_APP_URL` is unset rather than falling back to
 * `http://localhost:3000` the way `appBaseUrl()` does. A localhost one-click
 * endpoint is not merely useless here: the provider *will* POST to the
 * advertised URL, and a promise that cannot be kept counts against the sending
 * domain's reputation. No header is the safe answer.
 */
export function listUnsubscribeHeaders(unsubscribeToken: string | undefined): ListUnsubscribeHeaders | null {
  const token = unsubscribeToken?.trim()
  if (!token) return null

  const base = process.env.NEXT_PUBLIC_APP_URL?.trim().replace(/\/+$/, '')
  if (!base) return null

  return {
    // Angle brackets are required by RFC 2369; a bare URL is ignored.
    'List-Unsubscribe': `<${base}/api/unsubscribe?token=${encodeURIComponent(token)}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  }
}
