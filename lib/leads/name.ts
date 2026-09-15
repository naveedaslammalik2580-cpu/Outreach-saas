/**
 * A lead's name: entered as one optional field, stored as two columns.
 *
 * `Lead.firstName` and `Lead.lastName` stay separate in the schema because
 * templates personalise with `{{firstName}}`. The form asks for a single
 * optional "Name", so it is split here — first word, then the rest — and an
 * absent name is stored as empty strings rather than a placeholder that would
 * end up in a real email ("Hi Unknown,").
 *
 * Safe for both client and server: no imports.
 */

export function splitLeadName(name: string | null | undefined): { firstName: string; lastName: string } {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return { firstName: '', lastName: '' }
  return { firstName: parts[0]!, lastName: parts.slice(1).join(' ') }
}

/** The two stored columns joined back into the single "Name" the form edits. */
export function joinLeadName(lead: { firstName?: string | null; lastName?: string | null }): string {
  return [lead.firstName, lead.lastName].map((p) => (p ?? '').trim()).filter(Boolean).join(' ')
}

/**
 * What to call a lead in the interface. Falls back to the email address, and
 * then to a neutral word, so a lead saved without a name never renders blank.
 */
export function leadDisplayName(lead: { firstName?: string | null; lastName?: string | null; email?: string | null }): string {
  return joinLeadName(lead) || (lead.email ?? '').trim() || 'Unnamed lead'
}
