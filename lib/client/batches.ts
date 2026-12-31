import { apiRequest, type ApiResponse, type PaginatedResult } from './api'
import type { AutomationBatch, BatchRecipient } from '@/lib/workflow/types'

/** A batch as returned by the API, with display fields resolved server-side. */
export interface BatchView extends AutomationBatch {
  timezone?: string
  sendWindow?: import('@/lib/time/sendWindow').SendWindow | null
  ownerName: string
  needsReapproval?: boolean
  senderName: string | null
  senderEmail: string | null
  senderActive: boolean
  stateLabel: string
  stateDescription: string
  /**
   * Reason approval is blocked, or null when the batch is ready.
   *
   * Only evaluated by the single-batch endpoints (`GET /api/batches/[id]` and
   * every action that returns a batch). The list endpoint always returns null
   * here: the check costs several queries per batch and no list view shows it.
   * Read it from a batch fetched by id.
   */
  approvalBlocker: string | null
  conflicts?: { ids: string[]; canExclude: boolean; batches: { id: string; name: string }[] } | null
  dailySuccessCount: number
  dailyThreshold: number
  /** Pending steps already due; "Send due follow-ups" is offered only when > 0. */
  dueStepCount?: number
  /** Customer-facing status, e.g. "Waiting for daily limit reset …". */
  statusMessage?: string
  nextEligibleAt?: string | null
  remainingCount?: number
  dailyRemaining?: number
}

export interface ListBatchesParams {
  search?: string
  page?: number
  limit?: number
  /** Admin-only; a member may only pass their own id. */
  userId?: string
  state?: string
}

function query(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value))
  }
  const qs = search.toString()
  return qs ? `?${qs}` : ''
}

export function listBatches(
  params: ListBatchesParams = {},
): Promise<ApiResponse<PaginatedResult<BatchView>>> {
  return apiRequest('GET', `/api/batches${query({ ...params })}`)
}

export function listBatchOptions(): Promise<ApiResponse<{ items: Array<{ id: string; name: string }> }>> {
  return apiRequest('GET', '/api/batches?view=options')
}

export function excludeBatchConflicts(id: string, recipientIds: string[]): Promise<ApiResponse<{ removed: number }>> {
  return apiRequest('POST', '/api/batches/' + id + '/leads', { action: 'exclude-conflicts', recipientIds })
}

export function getBatch(id: string): Promise<ApiResponse<BatchView>> {
  return apiRequest('GET', `/api/batches/${id}`)
}

export interface CreateBatchData {
  name: string
  leadIds: string[]
  /** Admin-only: the member this batch belongs to. */
  ownerId?: string
}

export function createBatch(data: CreateBatchData): Promise<ApiResponse<BatchView>> {
  return apiRequest('POST', '/api/batches', data)
}

export interface UpdateBatchData {
  name?: string
  templateId?: string | null
  /** Edited copies — the source template is never modified. */
  subject?: string
  body?: string
  senderAccountId?: string
  scheduledAt?: string | null
}

export function updateBatch(
  id: string,
  data: UpdateBatchData,
): Promise<ApiResponse<BatchView>> {
  return apiRequest('PATCH', `/api/batches/${id}`, data)
}

export function listBatchRecipients(
  id: string,
  page = 1,
  limit = 50,
): Promise<ApiResponse<PaginatedResult<BatchRecipient>>> {
  return apiRequest('GET', `/api/batches/${id}/recipients${query({ page, limit })}`)
}

/** The single explicit action that approves and schedules a batch. */
export function approveBatch(id: string, sendWindow?: import('@/lib/time/sendWindow').SendWindow | null): Promise<ApiResponse<BatchView>> {
  return apiRequest('POST', `/api/batches/${id}/approve`, { sendWindow })
}

export function pauseBatch(id: string): Promise<ApiResponse<BatchView>> {
  return apiRequest('POST', `/api/batches/${id}/pause`)
}

export function resumeBatch(id: string): Promise<ApiResponse<BatchView>> {
  return apiRequest('POST', `/api/batches/${id}/resume`)
}

export function cancelBatch(id: string): Promise<ApiResponse<BatchView>> {
  return apiRequest('POST', `/api/batches/${id}/cancel`)
}

/** Manual sender change — never automatic rotation. */
export function changeBatchSender(
  id: string,
  senderAccountId: string,
): Promise<ApiResponse<BatchView>> {
  return apiRequest('POST', `/api/batches/${id}/sender`, { senderAccountId })
}

export interface SendDueResult {
  sent: number
  failed: number
  skipped: number
  uncertain: number
  /** Steps still pending in the batch, due now or later. */
  remaining: number
  /** Of those, already due (a run stops after 50 sends). */
  dueRemaining: number
}

/** Sends this batch's due steps now. Real sending; needs EMAIL_DELIVERY_ENABLED. */
export function sendDueSteps(id: string): Promise<ApiResponse<SendDueResult>> {
  return apiRequest('POST', `/api/batches/${id}/send-due`)
}

/** The toast text for a send-due summary, shared by both places that offer it. */
export function describeSendDue(r: SendDueResult): string {
  const parts = [`Sent ${r.sent}`, `failed ${r.failed}`]
  if (r.skipped) parts.push(`skipped ${r.skipped}`)
  if (r.uncertain) parts.push(`${r.uncertain} unconfirmed`)
  return `${parts.join(', ')}, ${r.remaining} remaining`
}


// ── Sequence steps ──────────────────────────────────────────────────────────

export interface SequenceStepInput {
  id?: string
  templateId?: string | null
  subject: string
  body: string
  /** Days after the previous accepted send. Ignored for step 1. */
  delayDays?: number
}

/** Replaces the whole sequence — also how steps are reordered and removed. */
export function saveBatchSteps(
  id: string,
  steps: SequenceStepInput[],
): Promise<ApiResponse<BatchView>> {
  return apiRequest<BatchView>('PUT', `/api/batches/${id}/steps`, { steps })
}

export interface AddLeadsResult {
  batch: BatchView
  added: number
  /** Names already enrolled in this batch. */
  duplicates: string[]
  /** Names already in another running sequence, so not enrolled twice. */
  overlapping: string[]
}

/** Adds already-imported leads to an existing editable batch. */
export function addLeadsToBatch(
  id: string,
  leadIds: string[],
): Promise<ApiResponse<AddLeadsResult>> {
  return apiRequest<AddLeadsResult>('POST', `/api/batches/${id}/leads`, { leadIds })
}
