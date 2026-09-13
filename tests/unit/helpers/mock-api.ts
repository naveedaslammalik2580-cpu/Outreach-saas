/**
 * Test harness for driving the mock API directly.
 *
 * Talks to the same router the browser talks to, so authorization is exercised
 * at the handler rather than inferred from whether a button is rendered.
 */
import { routeMockRequest, type MockResult } from '@/lib/mock/handler'
import { handleLeadImportUpload } from '@/lib/mock/handlers/leadImport'
import { resetMockDb, getDb, signIn, getCurrentUser } from '@/lib/mock/store'
import {
  ADMIN_ID,
  USER_ID,
  SECOND_USER_ID,
  OTHER_ADMIN_ID,
  DEMO_ADMIN_EMAIL,
  DEMO_USER_EMAIL,
} from '@/lib/mock/data'

export const IDS = {
  admin: ADMIN_ID,
  user: USER_ID,
  second: SECOND_USER_ID,
  otherWorkspaceAdmin: OTHER_ADMIN_ID,
} as const

export const EMAILS = {
  admin: DEMO_ADMIN_EMAIL,
  user: DEMO_USER_EMAIL,
} as const

export function req(method: string, path: string, body?: unknown): MockResult {
  if (method === 'POST' && body && typeof body === 'object' && !('brandId' in body) && ['/api/leads', '/api/campaigns', '/api/templates', '/api/sender-accounts', '/api/batches', '/api/leads/import/context'].includes(path)) {
    // Existing scenarios now explicitly choose the same brand as their fixture
    // owner/lead. Tests of missing or tampered brand input call the router directly.
    const rec = body as Record<string, unknown>
    const owner = rec['ownerId'] ?? rec['targetUserId'] ?? getCurrentUser()?.id
    const requestedLeadIds = rec['leadIds']
    const firstLead = Array.isArray(requestedLeadIds) ? getDb().leads.find(l => l.id === requestedLeadIds[0]) : undefined
    const brandId = firstLead?.brandId ?? (owner === SECOND_USER_ID ? 'brand_pentium' : owner === OTHER_ADMIN_ID ? 'brand_other' : 'brand_tetragenuis')
    body = { brandId, ...body }
  }
  return routeMockRequest(method, path, body)
}

/** Workbook upload, the one mock route that is asynchronous. */
export function uploadWorkbook(
  method: string,
  path: string,
  body: unknown,
): Promise<MockResult | null> {
  if (body instanceof FormData && !body.has('brandId')) {
    const owner = body.get('targetUserId') || getCurrentUser()?.id
    body.set('brandId', owner === SECOND_USER_ID ? 'brand_pentium' : owner === OTHER_ADMIN_ID ? 'brand_other' : 'brand_tetragenuis')
  }
  return handleLeadImportUpload(method, path, body)
}

export function data<T = any>(result: MockResult): T {
  return (result.payload as { data: T })?.data
}

export function errorOf(result: MockResult): string {
  return (result.payload as { error?: string })?.error ?? ''
}

/** Resets to pristine fixtures and signs the given demo user in. */
export function reset(as: keyof typeof IDS = 'admin'): void {
  resetMockDb()
  signIn(IDS[as])
}

/**
 * Clears the seeded daily send counters.
 *
 * The fixtures deliberately start snd_0002 at the threshold so the paused-batch
 * screen has something to show. Tests that need a sender with allowance left
 * call this first.
 */
export function clearSenderCounters(): void {
  getDb().senderCounters.length = 0
}

export { getDb, signIn, resetMockDb }
