import { API_ROUTES } from '@/lib/api/routes'
import { apiRequest, type ApiResponse, type PaginatedResult } from './api'
import type { ImportRow, ImportSummary } from '@/lib/workflow/types'

export interface Lead {
  brandId?: string
  brand?: { id: string; name: string }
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
  /** Reply assessment. Independent of `stage` — see lib/workflow/types.ts. */
  qualification?: string
  /** Batch whose sequence is currently running for this lead, if any. */
  activeBatchId?: string | null
  country?: string | null
  subscribers?: number | null
  channelUrl?: string | null
  ownerId: string
  owner?: { name: string }
  workspaceId: string
  createdAt: string
  updatedAt: string
}

/**
 * Only `email` is required. Send the name as one `name` field (split into
 * first/last on the server) or as `firstName`/`lastName`; both are optional.
 */
export interface CreateLeadData {
  name?: string
  firstName?: string
  lastName?: string
  email: string
  company?: string
  phone?: string
  linkedinUrl?: string
  notes?: string
  stage?: string
  country?: string
  subscribers?: number
  channelUrl?: string
}

export interface UpdateLeadData {
  /** Present (even '') replaces the stored name; absent leaves it unchanged. */
  name?: string
  firstName?: string
  lastName?: string
  email?: string
  company?: string
  /** '' clears the stored number. */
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
  /** Admin-only filter; a member may only pass their own id. */
  ownerId?: string
}

export function listLeads(params?: ListLeadsParams): Promise<ApiResponse<PaginatedResult<Lead>>> {
  const url = new URL(API_ROUTES.leads.list, typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000')
  if (params?.search) url.searchParams.set('q', params.search)
  if (params?.stage) url.searchParams.set('stage', params.stage)
  if (params?.page) url.searchParams.set('page', String(params.page))
  if (params?.limit) url.searchParams.set('limit', String(params.limit))
  if (params?.ownerId) url.searchParams.set('ownerId', params.ownerId)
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

/** One normalized row sent to the import endpoint. */
export interface ImportLeadsResult extends ImportSummary {
  importId: string
  targetUserId: string
}

/**
 * Duplicate context for the user an import targets.
 *
 * `ownedEmails` are that user's existing lead addresses, so the workbook can be
 * classified before anything is written. `otherUserEmails` is populated for
 * admins only and drives a non-blocking warning — it carries addresses alone
 * and never another user's lead details.
 */
export interface ImportContext {
  targetUserId: string
  ownedEmails: string[]
  otherUserEmails: string[]
}

export function getImportContext(
  targetUserId?: string,
): Promise<ApiResponse<ImportContext>> {
  return apiRequest<ImportContext>('POST', '/api/leads/import/context', { targetUserId })
}

/** A server-validated preview, awaiting confirmation. */
export interface ImportPreview {
  previewId: string
  worksheetName: string
  worksheets: string[]
  headers: string[]
  mapping: Array<string | ''>
  rows: ImportRow[]
  summary: ImportSummary
  expiresAt: string
}

/**
 * Uploads the actual workbook for server-side validation.
 *
 * The browser's own parse drives worksheet choice and immediate feedback, but
 * it is never the authority for which rows are accepted — the server re-parses
 * these exact bytes and produces the preview shown to the user.
 */
export function previewImport(input: {
  file: File
  worksheet?: string
  mapping?: Array<string | ''>
  targetUserId?: string
}): Promise<ApiResponse<ImportPreview>> {
  const form = new FormData()
  form.append('file', input.file)
  if (input.worksheet) form.append('worksheet', input.worksheet)
  if (input.mapping) form.append('mapping', JSON.stringify(input.mapping))
  if (input.targetUserId) form.append('targetUserId', input.targetUserId)
  return apiRequest<ImportPreview>('POST', '/api/leads/import/preview', form)
}

/**
 * Creates the leads for a previously returned preview.
 *
 * Idempotent on the server: confirming the same preview twice returns the first
 * result instead of importing again.
 */
export function confirmImport(previewId: string): Promise<ApiResponse<ImportLeadsResult>> {
  return apiRequest<ImportLeadsResult>('POST', '/api/leads/import/confirm', { previewId })
}

/** Admin-only reassignment; blocked when it would duplicate for the target. */
export function reassignLead(id: string, ownerId: string): Promise<ApiResponse<Lead>> {
  return apiRequest<Lead>('PATCH', API_ROUTES.leads.update(id), { ownerId })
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
  /** Present on a 202 uncertain outcome: delivery is unknown, do not resend. */
  outcome?: string
  message?: string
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

export function listReplies(page = 1, ownerId = '', handled = false): Promise<ApiResponse<RepliesResult>> {
  return apiRequest<RepliesResult>('GET', `/api/leads/replies?page=${page}&ownerId=${encodeURIComponent(ownerId)}&handled=${handled}`)
}

export function getRepliesCount(): Promise<ApiResponse<{ count: number }>> {
  return apiRequest<{ count: number }>('GET', '/api/leads/replies/count')
}

// ── Owner-scoped reply content ───────────────────────────────────────────────

export interface LeadReplyEntry {
  id: string
  fromEmail: string
  subject: string | null
  bodyText: string
  receivedAt: string
  createdAt: string
  /** The exact email log this is a reply to — never matched by address alone. */
  emailLogId: string
  providerMessageId: string
  /** Set for admins so the responsible user is identifiable. */
  respondedToUserId?: string
  respondedToUserName?: string
}

/** Fetch stored reply bodies for a lead. USER sees their own leads; ADMIN sees workspace leads. */
export function getLeadReplyContent(leadId: string): Promise<ApiResponse<LeadReplyEntry[]>> {
  return apiRequest<LeadReplyEntry[]>('GET', `/api/leads/${leadId}/replies`)
}

// ── Reply handling ──────────────────────────────────────────────────────────

/**
 * Sets the reply assessment. Deliberately does not touch `stage` — see
 * lib/workflow/types.ts for why qualification and pipeline stage are separate.
 */
export function setQualification(
  id: string,
  qualification: string,
): Promise<ApiResponse<Lead>> {
  return apiRequest<Lead>('PATCH', `/api/leads/${id}/qualification`, { qualification })
}

/** Reopens a reply that was marked handled. */
export function reopenReply(id: string): Promise<ApiResponse<Lead>> {
  return apiRequest<Lead>('POST', `/api/leads/${id}/reopen`)
}

export interface ExternalReplyData {
  bodyText: string
  subject?: string
  receivedAt?: string
}

/**
 * Logs a reply that arrived outside the product (a phone call, a forward).
 * Recorded as a manual entry, never as provider-confirmed mail.
 */
export function recordExternalReply(
  id: string,
  data: ExternalReplyData,
): Promise<ApiResponse<Lead>> {
  return apiRequest<Lead>('POST', `/api/leads/${id}/external-reply`, data)
}

export interface OneOffSendData extends SendLeadEmailData {
  scheduledAt?: string
  /** Explicit confirmation to pause a running sequence for this lead. */
  pauseSequence?: boolean
  /**
   * Stable per compose session: a double-click or retried submit replays the
   * same logical send instead of delivering a second copy.
   */
  idempotencyNonce: string
  /** Explicit confirmation to repeat an identical recent message. */
  confirmDuplicate?: boolean
}

export function sendOneOffEmail(
  id: string,
  data: OneOffSendData,
): Promise<ApiResponse<SendLeadEmailResult & { sequencePaused?: boolean; scheduledAt?: string }>> {
  return apiRequest('POST', `/api/leads/${id}/send`, data)
}
