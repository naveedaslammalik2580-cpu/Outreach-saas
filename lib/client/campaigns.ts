import { API_ROUTES } from '@/lib/api/routes'
import { apiRequest, type ApiResponse, type PaginatedResult } from './api'

export interface Campaign {
  brandId?: string
  brand?: { id: string; name: string }
  id: string
  name: string
  /** Set once a person has approved the content for sending. */
  approvedAt?: string | null
  approvedById?: string | null
  /** Fingerprint of the approved content; a mismatch means it was edited. */
  approvedSnapshot?: string | null
  /** True when the campaign was edited after approval and must be re-approved. */
  needsReapproval?: boolean
  /** Why this campaign cannot dispatch, if it cannot. */
  blockedReason?: string | null
  subject: string
  body: string
  fromEmail: string
  status: string
  dailyLimit?: number
  followUpDays?: number
  senderAccountId?: string
  templateId?: string
  ownerId: string
  workspaceId: string
  createdAt: string
  updatedAt: string
}

export interface CreateCampaignData {
  name: string
  subject: string
  body: string
  fromEmail: string
  dailyLimit?: number
  followUpDays?: number
  senderAccountId?: string
  templateId?: string
}

export interface UpdateCampaignData {
  name?: string
  subject?: string
  body?: string
  fromEmail?: string
  dailyLimit?: number
  followUpDays?: number
  status?: string
  senderAccountId?: string
  templateId?: string
}

export function listCampaigns(page = 1, limit = 20): Promise<ApiResponse<PaginatedResult<Campaign>>> {
  const url = new URL(API_ROUTES.campaigns.list, typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000')
  url.searchParams.set('page', String(page))
  url.searchParams.set('limit', String(limit))
  return apiRequest<PaginatedResult<Campaign>>('GET', url.pathname + url.search)
}

export function getCampaign(id: string): Promise<ApiResponse<Campaign>> {
  return apiRequest<Campaign>('GET', API_ROUTES.campaigns.get(id))
}

export function createCampaign(data: CreateCampaignData): Promise<ApiResponse<Campaign>> {
  return apiRequest<Campaign>('POST', API_ROUTES.campaigns.create, data)
}

export function updateCampaign(id: string, data: UpdateCampaignData): Promise<ApiResponse<Campaign>> {
  return apiRequest<Campaign>('PATCH', API_ROUTES.campaigns.update(id), data)
}

export function deleteCampaign(id: string): Promise<ApiResponse<null>> {
  return apiRequest<null>('DELETE', API_ROUTES.campaigns.delete(id))
}

export function sendCampaign(id: string): Promise<ApiResponse<{ sent: number; failed: number; skipped: number }>> {
  return apiRequest('POST', API_ROUTES.campaigns.send(id))
}

export function updateCampaignStatus(id: string, status: string): Promise<ApiResponse<Campaign>> {
  return apiRequest<Campaign>('PATCH', API_ROUTES.campaigns.status(id), { status })
}

export function addLeadToCampaign(campaignId: string, leadId: string): Promise<ApiResponse<unknown>> {
  return apiRequest<unknown>('POST', API_ROUTES.campaigns.addLead(campaignId), { leadId })
}

export function removeLeadFromCampaign(campaignId: string, leadId: string): Promise<ApiResponse<null>> {
  return apiRequest<null>('DELETE', API_ROUTES.campaigns.removeLead(campaignId, leadId))
}

/**
 * Approves a campaign's content for sending.
 *
 * Approval is separate from sending: this records that a person reviewed the
 * recipients, copy and sender. Dispatch remains a distinct action, and the
 * backend refuses to send anything that is unapproved or edited since.
 */
export function approveCampaign(id: string): Promise<ApiResponse<{ id: string; approved: boolean }>> {
  return apiRequest('POST', `/api/campaigns/${id}/approve`, {})
}
