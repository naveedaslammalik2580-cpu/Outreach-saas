import { API_ROUTES } from '@/lib/api/routes'
import { apiRequest, type ApiResponse, type PaginatedResult } from './api'

export interface Lead {
  id: string
  firstName: string
  lastName: string
  email: string
  company: string
  phone?: string | null
  linkedinUrl?: string | null
  notes?: string | null
  stage: string
  unsubscribed: boolean
  emailStatus?: string
  repliedAt?: string | null
  replyHandled?: boolean
  country?: string | null
  subscribers?: number | null
  channelUrl?: string | null
  ownerId: string
  workspaceId: string
  createdAt: string
  updatedAt: string
}

export interface CreateLeadData {
  firstName: string
  lastName: string
  email: string
  company: string
  phone?: string
  linkedinUrl?: string
  notes?: string
  stage?: string
  country?: string
  subscribers?: number
  channelUrl?: string
}

export interface UpdateLeadData {
  firstName?: string
  lastName?: string
  email?: string
  company?: string
  phone?: string
  linkedinUrl?: string
  notes?: string
  stage?: string
  country?: string
  subscribers?: number | null
  channelUrl?: string
}

export interface ListLeadsParams {
  search?: string
  stage?: string
  page?: number
  limit?: number
}

export function listLeads(params?: ListLeadsParams): Promise<ApiResponse<PaginatedResult<Lead>>> {
  const url = new URL(API_ROUTES.leads.list, typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000')
  if (params?.search) url.searchParams.set('q', params.search)
  if (params?.stage) url.searchParams.set('stage', params.stage)
  if (params?.page) url.searchParams.set('page', String(params.page))
  if (params?.limit) url.searchParams.set('limit', String(params.limit))
  return apiRequest<PaginatedResult<Lead>>('GET', url.pathname + url.search)
}

export function getLead(id: string): Promise<ApiResponse<Lead>> {
  return apiRequest<Lead>('GET', API_ROUTES.leads.get(id))
}

export function createLead(data: CreateLeadData): Promise<ApiResponse<Lead>> {
  return apiRequest<Lead>('POST', API_ROUTES.leads.create, data)
}

export function updateLead(id: string, data: UpdateLeadData): Promise<ApiResponse<Lead>> {
  return apiRequest<Lead>('PATCH', API_ROUTES.leads.update(id), data)
}

export function deleteLead(id: string): Promise<ApiResponse<null>> {
  return apiRequest<null>('DELETE', API_ROUTES.leads.delete(id))
}

export function unsubscribeLead(id: string): Promise<ApiResponse<Lead>> {
  return apiRequest<Lead>('POST', API_ROUTES.leads.unsubscribe(id))
}

export interface ImportLeadsResult {
  imported: number
  skipped: number
  errors: number
}

export function importLeads(leads: CreateLeadData[]): Promise<ApiResponse<ImportLeadsResult>> {
  return apiRequest<ImportLeadsResult>('POST', API_ROUTES.leads.import, { leads })
}

export interface SendLeadEmailData {
  senderAccountId: string
  subject: string
  body: string
}

export interface SendLeadEmailResult {
  emailLogId?: string
  messageId?: string
  provider?: string
}

export function sendLeadEmail(
  id: string,
  data: SendLeadEmailData,
): Promise<ApiResponse<SendLeadEmailResult>> {
  return apiRequest<SendLeadEmailResult>('POST', `/api/leads/${id}/send`, data)
}

export function markReplied(id: string): Promise<ApiResponse<Lead>> {
  return apiRequest<Lead>('POST', `/api/leads/${id}/mark-replied`)
}

export function markHandled(id: string): Promise<ApiResponse<Lead>> {
  return apiRequest<Lead>('POST', `/api/leads/${id}/mark-handled`)
}

export interface RepliesResult {
  items: Lead[]
  pagination: { page: number; limit: number; total: number; totalPages: number }
}

export function listReplies(page = 1): Promise<ApiResponse<RepliesResult>> {
  return apiRequest<RepliesResult>('GET', `/api/leads/replies?page=${page}`)
}

export function getRepliesCount(): Promise<ApiResponse<{ count: number }>> {
  return apiRequest<{ count: number }>('GET', '/api/leads/replies/count')
}

// ── Admin-only reply content ───────────────────────────────────────────────

export interface LeadReplyEntry {
  id: string
  fromEmail: string
  subject: string | null
  bodyText: string
  receivedAt: string
  createdAt: string
}

/** Fetch stored reply bodies for a lead. Server returns 403 for non-admins. */
export function getLeadReplyContent(leadId: string): Promise<ApiResponse<LeadReplyEntry[]>> {
  return apiRequest<LeadReplyEntry[]>('GET', `/api/leads/${leadId}/replies`)
}
