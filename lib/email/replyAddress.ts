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
