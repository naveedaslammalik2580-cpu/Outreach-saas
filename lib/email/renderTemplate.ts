import { renderTemplate as renderString, renderSubjectTemplate, buildLeadVariables } from './renderer'

export interface EmailTemplateInput {
  subject: string
  body: string
}

export interface RenderedEmail {
  subject: string
  body: string
}

/**
 * Renders both subject and body of an email template for a specific lead.
 * Variable syntax: {{firstName}}, {{lastName}}, {{fullName}}, {{email}},
 * {{company}}, {{phone}}, {{linkedinUrl}}
 * Missing values resolve to empty strings, except {{firstName}} and {{fullName}},
 * which fall back to "there" (see NAME_FALLBACK) — no raw {{placeholder}} is ever left in output.
 */
export function renderEmailTemplate(
  template: EmailTemplateInput,
  lead: {
    firstName: string
    lastName: string
    email: string
    company: string
    phone?: string | null
    linkedinUrl?: string | null
  },
): RenderedEmail {
  const vars = buildLeadVariables(lead)
  return {
    subject: renderSubjectTemplate(template.subject, vars),
    body: renderString(template.body, vars),
  }
}
