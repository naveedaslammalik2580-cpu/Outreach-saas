import Handlebars from 'handlebars'

export type TemplateVariables = Record<string, string>

/** A template that cannot be compiled must fail the send, never go out raw. */
export class TemplateRenderError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TemplateRenderError'
  }
}

/**
 * Triple-stache (`{{{company}}}`) is Handlebars' unescaped form. Template
 * authors do not need it — variables are lead fields, not markup — so it is
 * normalised to the escaped form instead of becoming an injection hole
 * (finding 54).
 */
function escapeTripleStache(template: string): string {
  return template.replace(/\{\{\{\s*([^{}]+?)\s*\}\}\}/g, '{{$1}}')
}

function render(
  template: string,
  variables: TemplateVariables,
  noEscape: boolean,
): string {
  try {
    // Compile and invoke inside the same guard: Handlebars surfaces some
    // parse errors at compile time and others on first invocation, and
    // either way the send must fail rather than go out raw.
    return Handlebars.compile(escapeTripleStache(template), { noEscape })(variables)
  } catch (error) {
    console.error('[renderer:render]', error)
    throw new TemplateRenderError(
      'This template could not be rendered. Check its {{variables}} and try again.',
    )
  }
}

/**
 * Renders a template for an HTML body: variable values are HTML-escaped, so
 * an imported lead name/company containing markup renders as text and can
 * never inject links or images into the message. The template's own markup
 * is untouched. Throws {@link TemplateRenderError} on a compile error rather
 * than returning the raw template with placeholders still in it.
 */
export function renderTemplate(template: string, variables: TemplateVariables): string {
  return render(template, variables, false)
}

/** Strips CR/LF and other control characters from a single-line value. */
export function stripHeaderControls(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
}

/**
 * Renders a template as plain text (the text/plain part, previews): no HTML
 * entities, and variable values are flattened to one line so lead data
 * cannot smuggle line breaks into the message structure.
 */
export function renderPlainTextTemplate(
  template: string,
  variables: TemplateVariables,
): string {
  const flattened = Object.fromEntries(
    Object.entries(variables).map(([key, value]) => [key, stripHeaderControls(value)]),
  )
  return render(template, flattened, true)
}

/**
 * Renders a subject line: plain text with CR/LF stripped from both the
 * template and the variable values, so a subject can never carry a header
 * injection toward any provider (finding 54).
 */
export function renderSubjectTemplate(
  template: string,
  variables: TemplateVariables,
): string {
  return stripHeaderControls(renderPlainTextTemplate(template, variables))
}

export function extractVariables(template: string): string[] {
  const regex = /\{\{\{?([^}]+)\}\}\}?/g
  const variables: string[] = []
  let match: RegExpExecArray | null

  while ((match = regex.exec(template)) !== null) {
    const varName = (match[1] ?? '').trim()
    if (varName && !variables.includes(varName)) {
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
