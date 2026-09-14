import crypto from 'crypto'

/**
 * The Message-ID we put on our own outbound mail, and how identifiers are
 * compared when a reply comes back.
 *
 * Why we mint our own
 * -------------------
 * Reply correlation works by matching a reply's `In-Reply-To` against the
 * `Message-ID` of the message it answers. We used to store whatever the sending
 * API handed back, but the two providers do not mean the same thing by that:
 *
 *   - Brevo returns the real RFC `Message-ID`, so matching worked.
 *   - Resend returns its own API UUID, which is *not* the `Message-ID` it stamps
 *     on the outgoing mail. A reply's `In-Reply-To` could therefore never equal
 *     the stored value, and every reply to a Resend-sent message was discarded
 *     as an unresolved conversation.
 *
 * Generating the identifier ourselves removes the dependency on provider
 * semantics entirely: the same value goes out as a header, is stored on the
 * `EmailLog`, and comes back in `In-Reply-To`. It also survives provider
 * failover — if Brevo refuses and Resend sends the retry, the logical message
 * keeps one identity.
 *
 * What is deliberately *not* in it
 * --------------------------------
 * Nothing derived from our data. The local part is random, not a lead id, user
 * id, workspace id or `EmailLog` id, and not a hash of any of them. A
 * `Message-ID` travels to the recipient and through every intermediate relay, so
 * anything encoded in it is effectively public and, worse, enumerable — a
 * sequential or id-derived local part would let a recipient probe for other
 * customers' messages. Randomness is the only property the routing needs: the
 * database turns the identifier back into a conversation.
 */

/** Fallback right-hand side when the app URL is missing or unparseable. */
const FALLBACK_MESSAGE_ID_HOST = 'mail.invalid'

/**
 * The domain used on the right of the `@`.
 *
 * Taken from the application's own URL so it is always a domain we control, and
 * so a deployment cannot accidentally stamp another organisation's domain on its
 * mail. No DNS record is required for this to work: a `Message-ID` is an opaque
 * identifier that clients echo back verbatim in `In-Reply-To`, it is never
 * resolved or delivered to.
 */
export function messageIdHost(): string {
  const raw = process.env.NEXT_PUBLIC_APP_URL?.trim()
  if (!raw) return FALLBACK_MESSAGE_ID_HOST
  try {
    const host = new URL(raw).hostname.trim().toLowerCase()
    return host.length ? host : FALLBACK_MESSAGE_ID_HOST
  } catch {
    return FALLBACK_MESSAGE_ID_HOST
  }
}

/**
 * A fresh RFC 5322 `Message-ID`, **without** angle brackets.
 *
 * Stored and compared in this bare, lowercased form; `formatMessageIdHeader`
 * adds the brackets for the wire. Uniqueness comes from a UUID plus 8 further
 * random bytes, which is far beyond what collision safety needs but costs
 * nothing and removes any argument about birthday bounds across workspaces.
 */
export function generateRfcMessageId(): string {
  const unique = `${crypto.randomUUID()}.${crypto.randomBytes(8).toString('hex')}`
  return `${unique}@${messageIdHost()}`.toLowerCase()
}

/** The same identifier in the angle-bracket form a mail header requires. */
export function formatMessageIdHeader(messageId: string): string {
  const bare = normalizeMessageId(messageId)
  return bare ? `<${bare}>` : ''
}

/**
 * Canonical form for storage and comparison.
 *
 * Strips surrounding angle brackets and whitespace and lowercases the result, so
 * `"<ABC@DOMAIN.COM>"`, `"ABC@DOMAIN.COM"` and `"<abc@domain.com>"` all reduce
 * to `abc@domain.com`.
 *
 * Matching is exact equality on this normalised value and nothing else. No
 * prefix matching, no substring search, no similarity: an identifier either is
 * the one we issued or it is not, and a near-miss must fail to match rather than
 * attach a customer's reply to somebody else's conversation.
 *
 * Note on case: the local part of a `Message-ID` is technically case-sensitive
 * per RFC 5322. Lowercasing is a deliberate, long-standing choice in this
 * codebase because real mail clients and relays do rewrite case, and the values
 * we generate are lowercase hex/UUID anyway, so no information is lost.
 */
export function normalizeMessageId(id: string | null | undefined): string | null {
  if (!id) return null
  const trimmed = id.trim().replace(/^<+/, '').replace(/>+$/, '').trim()
  return trimmed.length ? trimmed.toLowerCase() : null
}

/**
 * Every identifier in a `References` header, in the order the header lists them.
 *
 * `References` is ordered oldest-first and ends with the message being answered,
 * so the order carries real information: the **last** entry we recognise is the
 * most precise answer, not the newest row in our database. Callers get the list
 * verbatim and decide; this function only parses and normalises.
 *
 * Duplicates are collapsed while keeping first appearance, so a malformed header
 * cannot inflate the candidate set.
 */
export function parseMessageIdList(raw: string | null | undefined): string[] {
  if (!raw) return []
  const tokens = raw.match(/<[^>]+>/g) ?? raw.split(/[\s,]+/)
  const seen = new Set<string>()
  const out: string[] = []
  for (const token of tokens) {
    const normalised = normalizeMessageId(token)
    if (normalised && !seen.has(normalised)) {
      seen.add(normalised)
      out.push(normalised)
    }
  }
  return out
}

/**
 * Previous name for {@link normalizeMessageId}.
 *
 * Kept because the provider-issued identifier is still stored and still has to
 * be normalised the same way — the function was never provider-specific, only
 * its name was. Retained as an alias rather than renamed at every call site so
 * this change stays reviewable.
 */
export const normalizeProviderMessageId = normalizeMessageId
