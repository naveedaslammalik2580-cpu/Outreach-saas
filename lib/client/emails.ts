import { API_ROUTES } from '@/lib/api/routes'
import { apiRequest, type ApiResponse } from './api'

export interface EmailLog {
  id: string
  to: string
  subject: string
  body: string
  status: string
  leadId: string
  campaignId?: string
  senderAccountId?: string
  sentById?: string
  sentBy?: { name: string }
  sentAt?: string
  openedAt?: string
  repliedAt?: string
  bouncedAt?: string
  createdAt: string
}

export function listEmails(
  limit = 200,
  leadId?: string,
  sentById?: string,
): Promise<ApiResponse<{ items: EmailLog[]; pagination: { page: number; limit: number } }>> {
  const params = new URLSearchParams({ limit: String(limit) })
  if (leadId)   params.set('leadId', leadId)
  if (sentById) params.set('sentById', sentById)
  return apiRequest('GET', `${API_ROUTES.emails.list}?${params.toString()}`)
}

export function getEmail(id: string): Promise<ApiResponse<EmailLog>> {
  return apiRequest<EmailLog>('GET', API_ROUTES.emails.get(id))
}
