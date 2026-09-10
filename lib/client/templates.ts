import { API_ROUTES } from '@/lib/api/routes'
import { apiRequest, type ApiResponse, type PaginatedResult } from './api'

export interface Template {
  brandId?: string
  brand?: { id: string; name: string }
  id: string
  name: string
  subject: string
  body: string
  variables: string[]
  ownerId: string
  workspaceId: string
  createdAt: string
  updatedAt: string
}

export interface CreateTemplateData {
  name: string
  subject: string
  body: string
  variables?: string[]
}

export interface UpdateTemplateData {
  name?: string
  subject?: string
  body?: string
  variables?: string[]
}

export function listTemplates(page = 1, limit = 20): Promise<ApiResponse<PaginatedResult<Template>>> {
  const url = new URL(API_ROUTES.templates.list, typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000')
  url.searchParams.set('page', String(page))
  url.searchParams.set('limit', String(limit))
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
