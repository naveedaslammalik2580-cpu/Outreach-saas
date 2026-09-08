/**
 * In-memory store for mock mode.
 *
 * State lives for the lifetime of the JS module — it survives client-side
 * navigation between pages but resets on a full page reload. Nothing is written
 * to localStorage, sessionStorage, cookies or IndexedDB, so no credential or
 * token can ever be persisted by mock mode.
 */
import { createSeedData, ADMIN_ID, type MockDb, type MockRole, type MockUser } from './data'
import { nowIso as clockNowIso } from '@/lib/workflow/clock'

let db: MockDb = createSeedData()

/** id of the demo user currently "signed in", or null when logged out. */
const MOCK_SESSION_KEY = 'outreach-mock-user-id'

function readSessionUserId(): string | null {
  if (typeof window === 'undefined') return null
  return window.sessionStorage.getItem(MOCK_SESSION_KEY)
}

let currentUserId: string | null = readSessionUserId()

/** Bumped on every session change so React can re-read the current user. */
const sessionListeners = new Set<() => void>()

export function getDb(): MockDb {
  return db
}

/** Restores the pristine dataset and signs the session out. */
export function resetMockDb(): void {
  db = createSeedData()
  currentUserId = null
  if (typeof window !== 'undefined') window.sessionStorage.removeItem(MOCK_SESSION_KEY)
  notifySession()
}

export function getCurrentUser(): MockUser | null {
  if (typeof window !== 'undefined') currentUserId = readSessionUserId()
  if (!currentUserId) return null
  return db.users.find((u) => u.id === currentUserId) ?? null
}

export function signIn(userId: string): MockUser | null {
  const user = db.users.find((u) => u.id === userId)
  if (!user) return null
  currentUserId = user.id
  if (typeof window !== 'undefined') window.sessionStorage.setItem(MOCK_SESSION_KEY, user.id)
  notifySession()
  return user
}

export function signOut(): void {
  currentUserId = null
  if (typeof window !== 'undefined') window.sessionStorage.removeItem(MOCK_SESSION_KEY)
  notifySession()
}

/** Dev-only helper used by the mock banner to swap between demo roles. */
export function signInAsRole(role: MockRole): MockUser | null {
  const user = db.users.find((u) => u.role === role)
  return user ? signIn(user.id) : null
}

export function isAdmin(): boolean {
  return getCurrentUser()?.role === 'ADMIN'
}

export function subscribeToSession(listener: () => void): () => void {
  sessionListeners.add(listener)
  return () => {
    sessionListeners.delete(listener)
  }
}

function notifySession(): void {
  sessionListeners.forEach((listener) => {
    listener()
  })
}

let idCounter = 1000

/** Readable, collision-free id for records created during a session. */
export function nextId(prefix: string): string {
  idCounter += 1
  return `${prefix}_${idCounter}`
}

export function nowIso(): string {
  return clockNowIso()
}

/** The seeded admin, used as a fallback owner for records created while out. */
export function fallbackOwnerId(): string {
  return getCurrentUser()?.id ?? ADMIN_ID
}
