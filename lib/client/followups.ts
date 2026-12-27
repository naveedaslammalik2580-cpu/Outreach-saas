import { API_ROUTES } from '@/lib/api/routes'
import { apiRequest, type ApiResponse } from './api'

export interface FollowUpLead {
  firstName: string
  lastName: string
  company: string
}

export interface FollowUp {
  brandId?: string
  brand?: { id: string; name: string }
  id: string
  scheduledAt: string
  note?: string | null
  done: boolean
  completedAt?: string | null
  leadId: string
  userId: string
  lead: FollowUpLead
}

export interface CreateFollowUpData {
  leadId: string
  scheduledAt: string
  note?: string
}

export interface UpdateFollowUpData {
  scheduledAt?: string
  note?: string
}

export function getFollowUps(done = false): Promise<ApiResponse<FollowUp[]>> {
  const path = done
    ? `${API_ROUTES.followups.list}?done=true`
    : API_ROUTES.followups.list
  return apiRequest<FollowUp[]>('GET', path)
}

export function createFollowUp(data: CreateFollowUpData): Promise<ApiResponse<FollowUp>> {
  return apiRequest<FollowUp>('POST', API_ROUTES.followups.create, data)
}

export function updateFollowUp(id: string, data: UpdateFollowUpData): Promise<ApiResponse<FollowUp>> {
  return apiRequest<FollowUp>('PATCH', API_ROUTES.followups.update(id), data)
}

export function deleteFollowUp(id: string): Promise<ApiResponse<null>> {
  return apiRequest<null>('DELETE', API_ROUTES.followups.delete(id))
}

export function markFollowUpDone(id: string): Promise<ApiResponse<FollowUp>> {
  return apiRequest<FollowUp>('POST', API_ROUTES.followups.done(id))
}

// ── Automated email steps ───────────────────────────────────────────────────

/**
 * One email a sequence will send (or has sent).
 *
 * Distinct from FollowUp, which is a task a person completes. These are never
 * "marked done" — they are paused, resumed or watched.
 */
export interface AutomatedStep {
  id: string
  batchId: string
  batchName: string
  batchState: string
  batchPausedReason?: string | null
  leadId: string
  leadName: string
  leadEmail: string
  leadCompany: string
  stepNumber: number
  totalSteps: number
  subject: string
  bodyPreview: string
  senderName: string | null
  senderEmail: string | null
  state: string
  stopReason: string | null
  plannedAt: string | null
  sentAt: string | null
  timezone: string
  ownerId: string
}

export function listAutomatedSteps(
  state?: string,
): Promise<ApiResponse<{ items: AutomatedStep[]; pagination: { page: number; limit: number; total: number; totalPages: number } }>> {
  const query = state ? `?state=${encodeURIComponent(state)}&limit=200` : '?limit=200'
  return apiRequest('GET', `/api/followups/automated${query}`)
}
