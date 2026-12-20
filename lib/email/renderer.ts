export type TemplateVariables = Record<string, string>

/** A template that cannot be rendered must fail the send, never go out raw. */
export class TemplateRenderError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TemplateRenderError'
  }
}

function escapeHtml(value: string): string {
  return value.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;')
}

function substitute(template: string, variables: TemplateVariables, escapeValues: boolean): string {
  // Block/partial/comment syntax ({{#if}}, {{/if}}, {{> x}}, {{! x}}) is not
  // supported by this simple renderer. Fail the send instead of letting the
  // raw markup go out (finding 54), as the old Handlebars compile error did.
  if (/\{\{\s*[#\/>!]/.test(template)) {
    throw new TemplateRenderError('Unsupported template syntax: block, partial and comment tags cannot be rendered')
  }
  // Simple {{variable}} substitution only. Handlebars compile uses eval-like
  // code generation, which browser CSP can block and crash the preview when a
  // user types {{firstName}} in the batch wizard. Unknown variables render
  // empty, matching the previous behaviour for missing values. Triple-stache
  // is normalised to the same escaped form (finding 54).
  return template.replace(/\{\{\{?\s*([a-zA-Z0-9_]+)\s*\}\}\}?/g, (_m, name: string) => {
    const value = variables[name] ?? ''
    return escapeValues ? escapeHtml(value) : value
  })
}

/** HTML body: variable values are HTML-escaped (finding 54). */
export function renderTemplate(template: string, variables: TemplateVariables): string {
  return substitute(template, variables, true)
}

/** Strips CR/LF and other control characters from a single-line value. */
export function stripHeaderControls(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
}

/** Plain text: no HTML entities, values flattened to one line. */
export function renderPlainTextTemplate(template: string, variables: TemplateVariables): string {
  const flattened = Object.fromEntries(Object.entries(variables).map(([k,v])=>[k,stripHeaderControls(v)]))
  return substitute(template, flattened, false)
}

/** Subject line: plain text, CR/LF stripped, no header injection (finding 54). */
export function renderSubjectTemplate(template: string, variables: TemplateVariables): string {
  return stripHeaderControls(renderPlainTextTemplate(template, variables))
}

export function extractVariables(template: string): string[] {
  const regex = /\{\{\{?\s*([a-zA-Z0-9_]+)\s*\}\}\}?/g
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
