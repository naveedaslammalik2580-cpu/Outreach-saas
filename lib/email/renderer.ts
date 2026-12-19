export type TemplateVariables = Record<string, string>

export function renderTemplate(template: string, variables: TemplateVariables): string {
  // Simple {{variable}} substitution only. Handlebars compile uses eval-like
  // code generation, which browser CSP can block and crash the preview when a
  // user types {{firstName}} in the batch wizard. Unknown variables render
  // empty, matching the previous behaviour for missing values.
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, name: string) => variables[name] ?? '')
}

export function extractVariables(template: string): string[] {
  const regex = /\{\{([^}]+)\}\}/g
  const variables: string[] = []
  let match: RegExpExecArray | null

  while ((match = regex.exec(template)) !== null) {
    const varName = match[1].trim()
    if (!variables.includes(varName)) {
      variables.push(varName)
    }
  }

  return variables
}

/**
 * What `{{firstName}}` and `{{fullName}}` become when the lead has no name.
 *
 * A lead needs only an email, so "Hi {{firstName}}," would otherwise send as
 * "Hi ,". Only these two name variables fall back; every other variable
 * (`{{company}}`, `{{email}}`, `{{lastName}}` …) renders empty when missing,
 * because "there" would read wrongly in their place. A single constant for now
 * so it can become a per-template setting later.
 */
export const NAME_FALLBACK = 'there'

export function buildLeadVariables(lead: {
  firstName: string
  lastName: string
  email: string
  company: string
  phone?: string | null
  linkedinUrl?: string | null
  country?: string | null
  subscribers?: number | null
  channelUrl?: string | null
}): TemplateVariables {
  const firstName = (lead.firstName ?? '').trim()
  const lastName = (lead.lastName ?? '').trim()
  return {
    firstName: firstName || NAME_FALLBACK,
    lastName,
    fullName: `${firstName} ${lastName}`.trim() || NAME_FALLBACK,
    email: lead.email ?? '',
    company: lead.company ?? '',
    phone: lead.phone ?? '',
    linkedinUrl: lead.linkedinUrl ?? '',
    country: lead.country ?? '',
    subscribers: lead.subscribers != null ? String(lead.subscribers) : '',
    channelUrl: lead.channelUrl ?? '',
  }
}
