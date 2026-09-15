import Handlebars from 'handlebars'

export type TemplateVariables = Record<string, string>

export function renderTemplate(template: string, variables: TemplateVariables): string {
  try {
    const compiled = Handlebars.compile(template, { noEscape: true })
    return compiled(variables)
  } catch (error) {
    console.error('[renderer:renderTemplate]', error)
    return template
  }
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
  return {
    firstName: lead.firstName,
    lastName: lead.lastName,
    fullName: `${lead.firstName} ${lead.lastName}`.trim(),
    email: lead.email,
    company: lead.company,
    phone: lead.phone ?? '',
    linkedinUrl: lead.linkedinUrl ?? '',
    country: lead.country ?? '',
    subscribers: lead.subscribers != null ? String(lead.subscribers) : '',
    channelUrl: lead.channelUrl ?? '',
  }
}
