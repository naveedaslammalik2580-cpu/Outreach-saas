import { API_ROUTES } from '@/lib/api/routes'
import { apiRequest, type ApiResponse, type PaginatedResult } from './api'

export interface SenderAccount {
  brandId?: string
  brand?: { id: string; name: string }
  id: string
  email: string
  name: string
  dailyLimit: number
  dailySent: number
  isActive: boolean
  warmupStatus: string
  /** Who created this sender. It does not limit use: every member of its brand may send through it. */
  ownerId: string
  workspaceId: string
  createdAt: string
  updatedAt: string
}

export interface CreateSenderAccountData {
  /**
   * Required, and chosen explicitly in the form rather than inherited from the
   * brand selector in the top bar. That selector can sit on "All Brands", which
   * used to leave this field off the request entirely and make the API answer
   * "Select a brand." with nowhere in the UI to select one.
   */
  brandId: string
  email: string
  name: string
  dailyLimit?: number
}

export interface UpdateSenderAccountData {
  name?: string
  dailyLimit?: number
  isActive?: boolean
  warmupStatus?: string
}

export function listSenderAccounts(page = 1, limit = 20): Promise<ApiResponse<PaginatedResult<SenderAccount>>> {
  const url = new URL(API_ROUTES.senderAccounts.list, typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000')
  url.searchParams.set('page', String(page))
  url.searchParams.set('limit', String(limit))
  return apiRequest<PaginatedResult<SenderAccount>>('GET', url.pathname + url.search)
}

export function getSenderAccount(id: string): Promise<ApiResponse<SenderAccount>> {
  return apiRequest<SenderAccount>('GET', API_ROUTES.senderAccounts.get(id))
}

export function createSenderAccount(data: CreateSenderAccountData): Promise<ApiResponse<SenderAccount>> {
  return apiRequest<SenderAccount>('POST', API_ROUTES.senderAccounts.create, data)
}

export function updateSenderAccount(id: string, data: UpdateSenderAccountData): Promise<ApiResponse<SenderAccount>> {
  return apiRequest<SenderAccount>('PATCH', API_ROUTES.senderAccounts.update(id), data)
}

export function deleteSenderAccount(id: string): Promise<ApiResponse<null>> {
  return apiRequest<null>('DELETE', API_ROUTES.senderAccounts.delete(id))
}

export function verifySenderAccount(id: string): Promise<ApiResponse<{ ok: boolean; message: string }>> {
  return apiRequest('POST', API_ROUTES.senderAccounts.verify(id))
}
