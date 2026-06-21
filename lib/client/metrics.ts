import { API_ROUTES } from '@/lib/api/routes'
import { apiRequest, type ApiResponse } from './api'
import type { UserMetrics, AdminMetrics } from '@/lib/db/types'

export function getUserMetrics(): Promise<ApiResponse<UserMetrics>> {
  return apiRequest<UserMetrics>('GET', API_ROUTES.metrics)
}

export function getAdminMetrics(): Promise<ApiResponse<AdminMetrics>> {
  return apiRequest<AdminMetrics>('GET', API_ROUTES.metrics)
}
