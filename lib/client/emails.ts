import { API_ROUTES } from '@/lib/api/routes'
import { apiRequest, type ApiResponse, type Pagination } from './api'

export interface EmailLog {
  brandId?: string
  brand?: { id: string; name: string }
  id: string
  to: string
  subject: string
  /**
   * The rendered message. Not included in `listEmails` results — lists never
   * display it and it is the largest column — so read it from a single email.
   */
  body?: string
  status: string
  /** ACCEPTED | FAILED | UNCERTAIN — uncertain may have been delivered. */
  outcome?: string
  leadId: string
  campaignId?: string
  /** Automation batch that produced this email, when it came from one. */
  batchId?: string
  /** The batch step that sent it; a step after the first is a follow-up. */
  batchStepNumber?: number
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
  lead?: { firstName: string | null; lastName: string | null; company: string | null }
  openedAt?: string
  clickedAt?: string
  repliedAt?: string
  bouncedAt?: string
  createdAt: string
}

export function listEmails(
  limit = 200,
  leadId?: string,
  sentById?: string,
  campaignId?: string,
): Promise<ApiResponse<{ items: EmailLog[]; pagination: { page: number; limit: number } }>> {
  const params = new URLSearchParams({ limit: String(limit) })
  if (leadId)   params.set('leadId', leadId)
  if (sentById) params.set('sentById', sentById)
  if (campaignId) params.set('campaignId', campaignId)
  return apiRequest('GET', `${API_ROUTES.emails.list}?${params.toString()}`)
}

export function getEmail(id: string): Promise<ApiResponse<EmailLog>> {
  return apiRequest<EmailLog>('GET', API_ROUTES.emails.get(id))
}

/** One send whose provider outcome was never resolved. */
export interface UncertainSend {
  id: string
  to: string
  subject: string
  attemptedAt: string
  provider: string | null
  providerMessageId: string | null
  rfcMessageId: string | null
  idempotencyKey: string | null
  batchId: string | null
  batchStepNumber: number | null
  leadId: string | null
  leadName: string | null
  leadCompany: string | null
  ownerId: string | null
  ownerName: string | null
  actingUserName: string | null
  senderName: string | null
  senderEmail: string | null
  claimState?: 'ABANDONED' | 'CONFIRMED_UNCERTAIN'
}

/**
 * Admin-only list of sends awaiting reconciliation. Resolution requires
 * provider evidence and an audit note; there is no blind retry.
 */
export function listUncertainSends(
  page = 1,
  limit = 20,
): Promise<ApiResponse<{ items: UncertainSend[]; pagination: Pagination }>> {
  return apiRequest('GET', `/api/emails/uncertain?page=${page}&limit=${limit}`)
}

/** Audited manual resolution of an uncertain send (admin only). */
export function resolveUncertainSend(
  id: string,
  resolution: 'ACCEPTED' | 'NOT_SENT',
  note: string,
): Promise<ApiResponse<{ id: string; resolution: string }>> {
  return apiRequest('POST', `/api/emails/uncertain/${id}`, { resolution, note })
}
