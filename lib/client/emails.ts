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
  sentAt?: string
  openedAt?: string
  repliedAt?: string
  bouncedAt?: string
  createdAt: string
}

export function listEmails(limit = 100, leadId?: string): Promise<ApiResponse<EmailLog[]>> {
  const url = `${API_ROUTES.emails.list}?limit=${limit}${leadId ? `&leadId=${leadId}` : ''}`
  return apiRequest<EmailLog[]>('GET', url)
}

export function getEmail(id: string): Promise<ApiResponse<EmailLog>> {
  return apiRequest<EmailLog>('GET', API_ROUTES.emails.get(id))
}
