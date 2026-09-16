/**
 * The From header, in one place.
 *
 * A sender account's display name is optional: an address may send as
 * `"Amir Nazir" <amir@tetramagnet.com>` or as plain `amir@tetramagnet.com`.
 * Without a single builder the empty case leaks out as `"" <amir@…>`, which
 * some receivers show literally and some spam filters treat as malformed.
 *
 * `formatFromHeader` is the only place a From header is assembled, and
 * `parseFromHeader` the only place one is taken apart — Brevo wants the name
 * and address as separate JSON fields, and must be given no name at all rather
 * than an empty one.
 */

/** `"Name" <email>`, or bare `email` when there is no display name. */
export function formatFromHeader(name: string | null | undefined, email: string): string {
  const address = email.trim()
  // Quoted-string escaping: a name containing a quote or backslash would
  // otherwise end the quoted section early and corrupt the header.
  const display = (name ?? '').trim().replace(/[\\"]/g, '')
  return display ? `"${display}" <${address}>` : address
}

/** The two halves of a From header. `name` is null when it carries none. */
export function parseFromHeader(from: string): { name: string | null; email: string } {
  const match = from.match(/^"?([^"<]*)"?\s*<([^>]+)>$/)
  if (!match) return { name: null, email: from.trim() }
  const name = match[1]!.trim()
  return { name: name || null, email: match[2]!.trim() }
}
