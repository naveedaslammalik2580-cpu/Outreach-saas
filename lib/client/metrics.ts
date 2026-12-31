import { API_ROUTES } from '@/lib/api/routes'
import { apiRequest, type ApiResponse } from './api'
import type { UserMetrics, AdminOverview } from '@/lib/db/types'

export function getUserMetrics(): Promise<ApiResponse<UserMetrics>> {
  return apiRequest<UserMetrics>('GET', API_ROUTES.metrics)
}

export function getAdminOverview(): Promise<ApiResponse<AdminOverview>> {
  return apiRequest<AdminOverview>('GET', API_ROUTES.metrics + '?view=overview')
}
