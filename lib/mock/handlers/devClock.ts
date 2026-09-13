/**
 * Development-only simulation clock control.
 *
 * Sequences wait real days between steps, which is impossible to click through.
 * These routes move the mock clock forward so the next due step can be
 * exercised by hand.
 *
 * This is a development aid, not a feature. Every route here refuses unless
 * mock mode is active, and mock mode can never be active in a production build
 * (see lib/mock/config.ts), so none of it is reachable in a deployed app.
 */
import { isMockMode } from '../config'
import { getDb } from '../store'
import { now, setClockForTesting } from '@/lib/workflow/clock'
import { earliestDueAt } from '@/lib/workflow/sequence'
import { fail, intParam, type MockResult, ok, unauthorized } from './shared'
import { getCurrentUser } from '../store'

/** Offset applied on top of real time, in milliseconds. */
let offsetMs = 0

function applyOffset(): void {
  const base = offsetMs
  setClockForTesting(() => new Date(Date.now() + base))
}

export function resetDevClock(): void {
  offsetMs = 0
  setClockForTesting(() => new Date())
}

export function handleDevClock(
  method: string,
  path: string,
  params: URLSearchParams,
): MockResult | null {
  if (!path.startsWith('/api/dev/')) return null

  // Belt and braces: the route table only reaches here in mock mode, and this
  // makes the refusal explicit if that ever changes.
  if (!isMockMode()) {
    return fail('Development simulation controls are not available.', 404)
  }
  if (!getCurrentUser()) return unauthorized()

  if (path === '/api/dev/clock' && method === 'GET') {
    const db = getDb()
    return ok({
      simulatedNow: now().toISOString(),
      offsetMinutes: Math.round(offsetMs / 60_000),
      timezone: db.workspace.timezone,
      nextDueAt: earliestDueAt(db.batchRecipients),
    })
  }

  if (path === '/api/dev/clock/advance' && method === 'POST') {
    const minutes = intParam(params, 'minutes', 0)
    if (minutes > 0) {
      offsetMs += minutes * 60_000
      applyOffset()
      return ok({ simulatedNow: now().toISOString(), offsetMinutes: Math.round(offsetMs / 60_000) })
    }

    // With no explicit amount, jump just past the next due step so the very
    // next simulate call has something to do.
    const nextDue = earliestDueAt(getDb().batchRecipients)
    if (!nextDue) {
      return ok({
        simulatedNow: now().toISOString(),
        offsetMinutes: Math.round(offsetMs / 60_000),
        message: 'Nothing is waiting on a due time.',
      })
    }
    const delta = new Date(nextDue).getTime() - now().getTime() + 60_000
    offsetMs += Math.max(delta, 0)
    applyOffset()
    return ok({
      simulatedNow: now().toISOString(),
      offsetMinutes: Math.round(offsetMs / 60_000),
      advancedToward: nextDue,
    })
  }

  if (path === '/api/dev/clock/reset' && method === 'POST') {
    resetDevClock()
    return ok({ simulatedNow: now().toISOString(), offsetMinutes: 0 })
  }

  return null
}
