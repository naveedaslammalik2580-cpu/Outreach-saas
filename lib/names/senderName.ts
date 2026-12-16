/**
 * How a sender account is labelled in pickers and lists.
 *
 * The display name is optional, so the label must not degenerate into
 * " (amir@tetramagnet.com)" with a blank in front of it. Mirrors
 * `lib/names/leadName.ts`, which does the same for leads.
 */
export function senderLabel(sender: { name?: string | null; email: string }): string {
  const name = (sender.name ?? '').trim()
  return name ? `${name} (${sender.email})` : sender.email
}
