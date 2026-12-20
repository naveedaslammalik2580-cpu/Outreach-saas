/**
 * Wall-clock time in a named IANA timezone, converted to and from the exact
 * instant that gets stored.
 *
 * Why this exists: a schedule picked as "6:05 PM" must mean 6:05 PM where the
 * user is, and the screen must say which zone that is. Slicing a UTC ISO
 * string into a local input (or formatting in the browser zone while
 * labelling it with the workspace zone) silently shifts the send by hours.
 * Every conversion here goes through Intl with an explicit zone, so the
 * picked wall time, the displayed time, and the stored instant always agree.
 */

export interface WallParts {
  year: number
  /** 1-12 */
  month: number
  day: number
  /** 0-23 */
  hour: number
  minute: number
}

export function isValidTimeZone(zone: string | undefined | null): zone is string {
  if (!zone) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone })
    return true
  } catch {
    return false
  }
}

/**
 * The zone a schedule is picked and shown in.
 *
 * A workspace zone the admin actually set wins, so a team in one city sees
 * one clock. The schema default is UTC, which nobody picked — treating it as
 * a choice would show a Karachi user UTC times — so an unset/UTC workspace
 * falls back to the browser's own zone. Set the workspace zone in
 * Settings → General to pin it for everyone.
 */
export function resolveScheduleZone(
  workspaceZone: string | undefined | null,
  browserZone: string | undefined | null,
): string {
  if (isValidTimeZone(workspaceZone) && workspaceZone !== 'UTC') return workspaceZone
  if (isValidTimeZone(browserZone)) return browserZone
  return isValidTimeZone(workspaceZone) ? workspaceZone : 'UTC'
}

/** The browser's IANA zone, or undefined outside a browser. */
export function browserTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone
  } catch {
    return undefined
  }
}

/** Wall-clock parts of `instant` as seen in `zone`. */
export function wallPartsInZone(instant: Date, zone: string): WallParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(instant)
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? '0')
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    // h23 can report midnight as 24 in some engines; normalise it.
    hour: get('hour') % 24,
    minute: get('minute'),
  }
}

/** Offset of `zone` from UTC, in ms, at `instant` (positive east of UTC). */
function zoneOffsetMs(instant: Date, zone: string): number {
  const p = wallPartsInZone(instant, zone)
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute)
  // Truncate to the minute: wall parts carry no seconds.
  const truncated = Math.floor(instant.getTime() / 60000) * 60000
  return asUtc - truncated
}

/**
 * The exact instant at which clocks in `zone` read `parts`.
 *
 * Two passes: guess with the offset at the naive UTC reading, then re-check
 * with the offset at the guessed instant, which settles DST boundaries.
 */
export function zonedWallTimeToInstant(parts: WallParts, zone: string): Date {
  const naiveUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute)
  let instant = naiveUtc - zoneOffsetMs(new Date(naiveUtc), zone)
  instant = naiveUtc - zoneOffsetMs(new Date(instant), zone)
  return new Date(instant)
}

/** e.g. "Sun, 20 Dec 2026, 6:05 PM" — the wall time in `zone`. */
export function formatInZone(instant: Date, zone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(instant)
}

/** e.g. "Asia/Karachi" — shown next to every picked/displayed schedule time. */
export function zoneLabel(zone: string): string {
  return zone.replace(/_/g, ' ')
}
