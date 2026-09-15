import { apiRequest, type ApiResponse } from './api'
import { readItems } from './shape'

export interface UnmatchedReply {
  id: string
  provider: string
  fromEmail: string
  subject: string | null
  /** Plain text only — the server never returns the stored HTML part. */
  bodyText: string | null
  reason: string
  receivedAt: string
  reviewed: boolean
  reviewedAt: string | null
  reviewedByName: string | null
}

export interface UnmatchedRepliesPage {
  items: UnmatchedReply[]
  pagination: { page: number; limit: number; total: number; totalPages: number }
}

const BASE = '/api/admin/unmatched-replies'

/**
 * A page of unmatched inbound mail.
 *
 * Normalised through `readItems` for the same reason every other list is: the
 * declared type is a promise the route cannot be made to keep, and a payload
 * this build does not understand must render as empty rather than throw inside
 * a render and take the page down.
 */
export async function listUnmatchedReplies(
  page = 1,
  includeReviewed = false,
): Promise<ApiResponse<UnmatchedRepliesPage>> {
  const query = `?page=${page}&limit=20${includeReviewed ? '&includeReviewed=true' : ''}`
  const res = await apiRequest<unknown>('GET', BASE + query)
  if (res.error) return { data: null, error: res.error }

  const payload = res.data as { pagination?: UnmatchedRepliesPage['pagination'] } | null
  return {
    data: {
      items: readItems<UnmatchedReply>(payload),
      pagination: payload?.pagination ?? { page, limit: 20, total: 0, totalPages: 1 },
    },
    error: null,
  }
}

export function markUnmatchedReviewed(id: string): Promise<ApiResponse<{ id: string }>> {
  return apiRequest<{ id: string }>('PATCH', `${BASE}/${id}`)
}

/** Marks every unmatched message the admin can see as reviewed. */
export function markAllUnmatchedReviewed(): Promise<ApiResponse<{ count: number }>> {
  return apiRequest<{ count: number }>('POST', `${BASE}/review-all`)
}
