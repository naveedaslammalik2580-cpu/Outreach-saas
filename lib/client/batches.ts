import { apiRequest, type ApiResponse, type PaginatedResult } from './api'
import type { AutomationBatch, BatchStep, BatchRecipient } from '@/lib/workflow/types'

/** A batch as returned by the API, with display fields resolved server-side. */
export interface BatchView extends AutomationBatch {
  ownerName: string
  senderName: string | null
  senderEmail: string | null
  senderActive: boolean
  stateLabel: string
  stateDescription: string
  /** Reason approval is blocked, or null when the batch is ready. */
  approvalBlocker: string | null
  dailySuccessCount: number
  dailyThreshold: number
}

export interface ListBatchesParams {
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
export function approveBatch(id: string): Promise<ApiResponse<BatchView>> {
  return apiRequest('POST', `/api/batches/${id}/approve`)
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

export interface SimulateSendResult {
  batch: BatchView
  sentNow: number
  paused: boolean
}

/**
 * Advances simulated sending. Mock-mode only: nothing is transmitted, no
 * provider is contacted and no timer or job is started.
 */
export function simulateBatchSend(id: string): Promise<ApiResponse<SimulateSendResult>> {
  return apiRequest('POST', `/api/batches/${id}/simulate-send`)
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

export function listBatchSteps(id: string): Promise<ApiResponse<BatchStep[]>> {
  return apiRequest<BatchStep[]>('GET', `/api/batches/${id}/steps`)
}

/** Replaces the whole sequence — also how steps are reordered and removed. */
export function saveBatchSteps(
  id: string,
  steps: SequenceStepInput[],
): Promise<ApiResponse<BatchView>> {
  return apiRequest<BatchView>('PUT', `/api/batches/${id}/steps`, { steps })
}

export function addBatchStep(
  id: string,
  step: SequenceStepInput,
): Promise<ApiResponse<BatchView>> {
  return apiRequest<BatchView>('POST', `/api/batches/${id}/steps`, step)
}

export function removeBatchStep(id: string, stepId: string): Promise<ApiResponse<BatchView>> {
  return apiRequest<BatchView>('DELETE', `/api/batches/${id}/steps/${stepId}`)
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
