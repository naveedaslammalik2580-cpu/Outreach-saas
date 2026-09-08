/**
 * Response helpers, request parsing and the single implementation of the
 * ownership/role rules used by every mock handler.
 *
 * Keeping the guards here means the USER/ADMIN visibility rules are written
 * once. Handlers call `requireOwned...` rather than re-deriving the check.
 */
import { MOCK_SERVER_ERROR_TRIGGER } from '../config'
import { getCurrentUser, getDb, isAdmin } from '../store'

export interface MockResult {
  status: number
  payload: unknown
}

// ── responses ───────────────────────────────────────────────────────────────

export const ok = (data: unknown, status = 200): MockResult => ({
  status,
  payload: { success: true, data },
})

export const fail = (error: string, status: number): MockResult => ({
  status,
  payload: { success: false, error },
})

export const raw = (payload: unknown, status = 200): MockResult => ({ status, payload })

export const unauthorized = (): MockResult => fail('Unauthorized', 401)
export const forbidden = (): MockResult => fail('Forbidden', 403)
export const notFound = (what: string): MockResult => fail(`${what} not found`, 404)

// ── request parsing ─────────────────────────────────────────────────────────

export function asRecord(body: unknown): Record<string, unknown> {
  return body && typeof body === 'object' && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {}
}

export function str(rec: Record<string, unknown>, key: string): string | undefined {
  const value = rec[key]
  return typeof value === 'string' ? value : undefined
}

export function num(rec: Record<string, unknown>, key: string): number | undefined {
  const value = rec[key]
  return typeof value === 'number' ? value : undefined
}

export function bool(rec: Record<string, unknown>, key: string): boolean | undefined {
  const value = rec[key]
  return typeof value === 'boolean' ? value : undefined
}

/** Any text field containing the trigger forces a simulated 500. */
export function wantsServerError(rec: Record<string, unknown>): boolean {
  return Object.values(rec).some(
    (v) => typeof v === 'string' && v.includes(MOCK_SERVER_ERROR_TRIGGER),
  )
}

export function missing(rec: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = str(rec, key)
    if (!value || !value.trim()) return `${key} is required`
  }
  return null
}

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function paginate<T>(items: T[], page: number, limit: number) {
  const total = items.length
  const totalPages = Math.max(1, Math.ceil(total / limit))
  const start = (page - 1) * limit
  return {
    items: items.slice(start, start + limit),
    pagination: { page, limit, total, totalPages },
  }
}

export function intParam(params: URLSearchParams, key: string, fallback: number): number {
  const parsed = Number.parseInt(params.get(key) ?? '', 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

// ── ownership and role rules ────────────────────────────────────────────────

/** Id of the signed-in demo user, or null when signed out. */
export function currentUserId(): string | null {
  return getCurrentUser()?.id ?? null
}

/**
 * Restricts a collection to what the caller may see: admins get everything in
 * the workspace, members get only rows they own.
 */
export function visibleTo<T>(rows: T[], ownerOf: (row: T) => string | undefined): T[] {
  const me = getCurrentUser()
  if (!me) return []
  if (!isAdmin()) return rows.filter((row) => ownerOf(row) === me.id)
  // An admin is scoped to their own workspace, never across workspaces.
  const colleagues = workspaceMemberIds(me.workspaceId)
  return rows.filter((row) => {
    const owner = ownerOf(row)
    return owner !== undefined && colleagues.has(owner)
  })
}

/** Ids of every user in one workspace. */
export function workspaceMemberIds(workspaceId: string): Set<string> {
  return new Set(
    getDb()
      .users.filter((u) => u.workspaceId === workspaceId)
      .map((u) => u.id),
  )
}

/**
 * Resolves a single record with an ownership check.
 *
 * A record that exists but belongs to another user is reported as **404**, not
 * 403, so a member cannot probe for the existence of other users' records. A
 * 403 is reserved for actions a member may never perform on any record (for
 * example admin-only endpoints), where existence is not a secret.
 */
export function findOwned<T>(
  rows: T[],
  id: string,
  idOf: (row: T) => string,
  ownerOf: (row: T) => string | undefined,
): { record: T } | { error: MockResult } {
  const me = getCurrentUser()
  if (!me) return { error: unauthorized() }

  const record = rows.find((row) => idOf(row) === id)
  if (!record) return { error: notFound('Record') }

  const owner = ownerOf(record)
  const permitted = isAdmin()
    // Admins reach any record in their own workspace, and none outside it.
    ? owner !== undefined && workspaceMemberIds(me.workspaceId).has(owner)
    : owner === me.id

  if (!permitted) return { error: notFound('Record') }
  return { record }
}

/** Guard for endpoints only an admin may call at all. */
export function requireAdmin(): MockResult | null {
  return isAdmin() ? null : forbidden()
}

/**
 * Resolves the user a write should apply to.
 *
 * Members may only ever act for themselves — a `targetUserId` naming somebody
 * else is rejected rather than silently ignored. Admins may act for any member
 * of the workspace.
 */
export function resolveTargetUser(
  requested: string | undefined,
  memberIds: string[],
): { userId: string } | { error: MockResult } {
  const me = currentUserId()
  if (!me) return { error: unauthorized() }
  if (!requested || requested === me) return { userId: me }
  if (!isAdmin()) {
    return { error: forbidden() }
  }
  // The requested user must be in the caller's own workspace.
  const me2 = getCurrentUser()
  if (!me2 || !workspaceMemberIds(me2.workspaceId).has(requested)) {
    return { error: notFound('Member') }
  }
  if (!memberIds.includes(requested)) return { error: notFound('Member') }
  return { userId: requested }
}
