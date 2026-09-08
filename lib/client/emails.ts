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
  /** Automation batch that produced this email, when it came from one. */
  batchId?: string
  senderAccountId?: string
  sentById?: string
  /** Owner of the lead this email was sent to. Drives per-user visibility. */
  ownerId?: string
  /** Provider-side id; replies are matched on this, never on address alone. */
  providerMessageId?: string
  /** Who physically sent it — differs from ownerId when an admin acts. */
  actingUserId?: string
  /** AUTOMATED (a batch step) or MANUAL (a one-off send). */
  source?: 'AUTOMATED' | 'MANUAL'
  sentBy?: { name: string }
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
