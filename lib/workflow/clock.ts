/**
 * The one source of "now" for workflow logic.
 *
 * Sender thresholds reset on a workspace calendar day, so the day boundary has
 * to be testable without waiting for real midnight. Everything that needs the
 * current time goes through here, and tests install a fixed clock instead.
 */

/** IANA zone the workspace's calendar day is measured in. */
export const DEFAULT_WORKSPACE_TIMEZONE = 'UTC'

type Clock = () => Date

let clock: Clock = () => new Date()

export function now(): Date {
  return clock()
}

export function nowIso(): string {
  return clock().toISOString()
}

/**
 * Test-only: pins the clock. Returns a function that restores the real one.
 * Never called from application code.
 */
export function setClockForTesting(fixed: Date | (() => Date)): () => void {
  const previous = clock
  clock = typeof fixed === 'function' ? fixed : () => new Date(fixed)
  return () => {
    clock = previous
  }
}

/**
 * The workspace calendar day (YYYY-MM-DD) for an instant.
 *
 * Uses the workspace's timezone rather than UTC, so a threshold resets at local
 * midnight. `en-CA` is used because it formats as YYYY-MM-DD.
 */
export function workspaceDayFor(date: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date)
  } catch {
    // An unknown zone must not break sending; fall back to UTC.
    return date.toISOString().slice(0, 10)
  }
}
