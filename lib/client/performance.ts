import { apiRequest, type ApiResponse } from './api'
import type { MyPerformance, UserPerformance } from '@/lib/workflow/types'

export interface PerformanceFilters {
  /** Admin-only. A member requesting another user receives 403. */
  userId?: string
  /** Inclusive ISO calendar days, e.g. 2026-09-01. */
  from?: string
  to?: string
  campaignId?: string
  batchId?: string
}

export interface PerformanceResult {
  rows: UserPerformance[]
  /** False for members, who only ever receive their own row. */
  isAdminView: boolean
}

export function getPerformance(
  filters: PerformanceFilters = {},
): Promise<ApiResponse<PerformanceResult>> {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) {
    if (value) search.set(key, value)
  }
  const qs = search.toString()
  return apiRequest('GET', `/api/performance${qs ? `?${qs}` : ''}`)
}

/** The signed-in user's own figures for the selected brand. Never another user's. */
export function getMyPerformance(): Promise<ApiResponse<MyPerformance>> {
  return apiRequest('GET', '/api/performance/me')
}
