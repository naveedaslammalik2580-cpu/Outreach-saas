import { API_ROUTES } from '@/lib/api/routes'
import { apiRequest, type ApiResponse, type PaginatedResult } from './api'
import type { TemplateSignatureConfig } from '@/lib/templates/signature'

export interface Template extends Partial<TemplateSignatureConfig> {
  brandId?: string
  brand?: { id: string; name: string }
  id: string
  name: string
  subject: string
  body: string
  variables: string[]
  ownerId: string
  /** Name of the user who created it. Present on list responses. */
  createdByName?: string | null
  /** Emails sent using this template. Present on list responses. */
  timesUsed?: number
  workspaceId: string
  createdAt: string
  updatedAt: string
}

export interface CreateTemplateData extends Partial<TemplateSignatureConfig> {
  /**
   * Required, and chosen explicitly in the form rather than inherited from the
   * brand selector in the top bar. That selector can sit on "All Brands", which
   * used to leave this field off the request entirely and make the API answer
   * "Select a brand." with nowhere in the UI to select one.
   */
  brandId: string
  /** Optional. When blank the server names the template after its subject. */
  name?: string
  subject: string
  body: string
  variables?: string[]
}

export interface UpdateTemplateData extends Partial<TemplateSignatureConfig> {
  name?: string
  subject?: string
  body?: string
  variables?: string[]
}

/**
 * `mine` limits the list to the caller's own templates. Members only ever get
 * their own; for an admin it hides colleagues' templates, as the send dialog needs.
 */
export function listTemplates(page = 1, limit = 20, options: { mine?: boolean } = {}): Promise<ApiResponse<PaginatedResult<Template>>> {
  const url = new URL(API_ROUTES.templates.list, typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000')
  url.searchParams.set('page', String(page))
  url.searchParams.set('limit', String(limit))
  if (options.mine) url.searchParams.set('mine', '1')
  return apiRequest<PaginatedResult<Template>>('GET', url.pathname + url.search)
}

export function getTemplate(id: string): Promise<ApiResponse<Template>> {
  return apiRequest<Template>('GET', API_ROUTES.templates.get(id))
}

export function createTemplate(data: CreateTemplateData): Promise<ApiResponse<Template>> {
  return apiRequest<Template>('POST', API_ROUTES.templates.create, data)
}

export function updateTemplate(id: string, data: UpdateTemplateData): Promise<ApiResponse<Template>> {
  return apiRequest<Template>('PATCH', API_ROUTES.templates.update(id), data)
}

export function deleteTemplate(id: string): Promise<ApiResponse<null>> {
  return apiRequest<null>('DELETE', API_ROUTES.templates.delete(id))
}
