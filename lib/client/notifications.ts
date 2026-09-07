import { apiRequest, type ApiResponse, type PaginatedResult } from './api'
import type {
  AppNotification,
  NotificationSeverity,
  NotificationType,
} from '@/lib/workflow/types'

export interface ListNotificationsParams {
  page?: number
  limit?: number
  unread?: boolean
  type?: NotificationType
  severity?: NotificationSeverity
}

export function listNotifications(
  params: ListNotificationsParams = {},
): Promise<ApiResponse<PaginatedResult<AppNotification>>> {
  const search = new URLSearchParams()
  if (params.page) search.set('page', String(params.page))
  if (params.limit) search.set('limit', String(params.limit))
  if (params.unread) search.set('unread', 'true')
  if (params.type) search.set('type', params.type)
  if (params.severity) search.set('severity', params.severity)
  const qs = search.toString()
  return apiRequest('GET', `/api/notifications${qs ? `?${qs}` : ''}`)
}

export function getUnreadCount(): Promise<ApiResponse<{ count: number }>> {
  return apiRequest('GET', '/api/notifications/unread-count')
}

export function markNotificationRead(id: string): Promise<ApiResponse<AppNotification>> {
  return apiRequest('POST', `/api/notifications/${id}/read`)
}

export function markAllNotificationsRead(): Promise<
  ApiResponse<{ updated: number; readAt: string }>
> {
  return apiRequest('POST', '/api/notifications/read-all')
}
