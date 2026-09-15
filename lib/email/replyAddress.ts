/**
 * The one address every outbound message asks recipients to reply to.
 *
 * One address serves the whole installation — every workspace, every member.
 * That is deliberate and is what the reply pipeline is built around: a reply is
 * attributed by the RFC `Message-ID` it answers, never by the address it arrived
 * at, so there is nothing to gain from issuing a distinct address per user or
 * per conversation and a good deal of DNS and routing complexity to lose.
 *
 * It is configuration, never a literal in source. The receiving domain has to be
 * verified with the inbound provider before it can accept anything, so the value
 * belongs to the deployment rather than to the code, and a hard-coded fallback
 * would only mean sending mail that points at a domain nobody is listening on.
 *
 * `INBOUND_REPLY_ADDRESS` is canonical. `INBOUND_EMAIL_ADDRESS` is the previous
 * name and is still read, so a deployment that has not been updated keeps
 * working rather than silently dropping Reply-To on every message it sends.
 */

import crypto from 'crypto'

/** Canonical variable name, exported so callers and docs cannot drift. */
export const REPLY_ADDRESS_VAR = 'INBOUND_REPLY_ADDRESS'

/** Previous name, still honoured. Remove once every deployment has migrated. */
export const LEGACY_REPLY_ADDRESS_VAR = 'INBOUND_EMAIL_ADDRESS'

/**
 * The configured reply address, or `undefined` when none is set.
 *
 * `undefined` rather than a guess: with no address configured the send still
 * goes out, just without a Reply-To, and replies land wherever the From address
 * points. Inventing a plausible-looking address instead would produce mail that
 * asks people to write to a mailbox that does not exist.
 */
export function inboundReplyAddress(): string | undefined {
  const canonical = process.env[REPLY_ADDRESS_VAR]?.trim()
  if (canonical) return canonical
  const legacy = process.env[LEGACY_REPLY_ADDRESS_VAR]?.trim()
  return legacy || undefined
}

// ─── Per-message reply tokens ─────────────────────────────────────────────────
//
// Both Brevo and Resend replace the `Message-ID` we set with one of their own,
// and neither tells us the value they used, so a reply's `In-Reply-To` cannot be
// matched to the message it answers. The address is the one thing a mail client
// is guaranteed to echo back unchanged: replying goes *to* the Reply-To. Each
// message therefore gets its own sub-address, `replies+<token>@domain`, and the
// token is the conversation key.
//
// The token is random, carries no information and is stored on the EmailLog.
// It is lowercase alphanumeric rather than nanoid's mixed-case alphabet because
// the local part of an address is not reliably case-preserved end to end —
// clients, relays and inbound parsers do lowercase it — and a token that loses
// its case would match nothing. 16 characters of [a-z0-9] is ~82 bits, far past
// guessable.

const TOKEN_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789'
export const REPLY_TOKEN_LENGTH = 16
const TOKEN_PATTERN = new RegExp(`^[a-z0-9]{${REPLY_TOKEN_LENGTH}}$`)

/** A fresh, unguessable reply token. */
export function generateReplyToken(): string {
  let token = ''
  for (let i = 0; i < REPLY_TOKEN_LENGTH; i++) token += TOKEN_ALPHABET[crypto.randomInt(TOKEN_ALPHABET.length)]
  return token
}

/** Splits a configured address into its local part and domain. */
function splitAddress(address: string): { local: string; domain: string } | null {
  const at = address.lastIndexOf('@')
  if (at <= 0 || at === address.length - 1) return null
  return { local: address.slice(0, at), domain: address.slice(at + 1) }
}

/**
 * The Reply-To for one message: `replies+<token>@domain`, built from the
 * configured address, so the domain stays configuration rather than a literal.
 *
 * Falls back to the plain address when the token is missing or the configured
 * address cannot carry a sub-address, and to `undefined` when nothing is
 * configured — the same contract as `inboundReplyAddress`.
 */
export function inboundReplyAddressForToken(token: string | null | undefined): string | undefined {
  const base = inboundReplyAddress()
  if (!base || !token || !TOKEN_PATTERN.test(token)) return base
  const parts = splitAddress(base)
  // An address that already has a sub-address cannot take a second one.
  if (!parts || parts.local.includes('+')) return base
  return `${parts.local}+${token}@${parts.domain}`
}

/**
 * Every distinct reply token addressed in a list of recipients.
 *
 * Only sub-addresses of the configured reply address count — same local part,
 * same domain, case-insensitively — so a `+tag` on anybody else's address can
 * never be read as a token. Accepts bare addresses and `Name <addr>` forms.
 */
export function extractReplyTokens(recipients: ReadonlyArray<unknown>): string[] {
  const base = inboundReplyAddress()
  const parts = base ? splitAddress(base.toLowerCase()) : null
  if (!parts) return []

  const found = new Set<string>()
  for (const raw of recipients) {
    if (typeof raw !== 'string') continue
    const address = (raw.match(/<([^>]+)>/)?.[1] ?? raw).trim().toLowerCase()
    const candidate = splitAddress(address)
    if (!candidate || candidate.domain !== parts.domain) continue
    const plus = candidate.local.indexOf('+')
    if (plus < 0 || candidate.local.slice(0, plus) !== parts.local) continue
    const token = candidate.local.slice(plus + 1)
    if (TOKEN_PATTERN.test(token)) found.add(token)
  }
  return [...found]
}
