import { wallPartsInZone, zonedWallTimeToInstant, isValidTimeZone } from './zoned'

export type SendWindow = { days: number[]; start: string; end: string; zone: string }
export const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export function parseWindow(value: unknown): SendWindow | null {
  if (!value || typeof value !== 'object') return null
  const { days, start, end, zone } = value as SendWindow
  const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/
  if (!Array.isArray(days) || !days.length || days.length > 7 ||
      days.some(day => !Number.isInteger(day) || day < 0 || day > 6) ||
      typeof start !== 'string' || typeof end !== 'string' || !clock.test(start) || !clock.test(end) ||
      start >= end || typeof zone !== 'string' || !isValidTimeZone(zone)) return null
  return { days: [...new Set(days)].sort(), start, end, zone }
}

export function approvedWindow(batch: { approvalVersion: number; approvals?: { version: number; sequenceJson: unknown }[] }) {
  const approval = batch.approvals?.find(a => a.version === batch.approvalVersion)
  const first = Array.isArray(approval?.sequenceJson) ? approval.sequenceJson[0] : null
  if (!first?.sendWindow) return null
  const window = parseWindow(first.sendWindow)
  if (!window) throw new Error('Invalid approved sending window')
  return window
}

export function windowLabel(w: SendWindow) {
  return w.days.map(d => DAYS[d]).join(', ') + '  /  ' + w.start + ' - ' + w.end + ' (' + w.zone + ')'
}

const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3))

// Calendar arithmetic in the approved time zone, including DST changes.
export function nextWindow(at: Date, w: SendWindow | null): Date {
  if (!w) return at
  const local = wallPartsInZone(at, w.zone)
  const start = minutes(w.start)
  const end = minutes(w.end)
  const now = local.hour * 60 + local.minute
  for (let offset = 0; offset <= 14; offset++) {
    const d = new Date(Date.UTC(local.year, local.month - 1, local.day + offset))
    if (!w.days.includes(d.getUTCDay())) continue
    if (offset === 0 && now >= end) continue
    if (offset === 0 && now >= start) return at
    const candidate = zonedWallTimeToInstant({
      year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(),
      hour: Math.floor(start / 60), minute: start % 60,
    }, w.zone)
    const wall = wallPartsInZone(candidate, w.zone)
    const t = wall.hour * 60 + wall.minute
    if (candidate >= at && wall.day === d.getUTCDate() && t >= start && t < end) return candidate
  }
  throw new Error('No eligible sending window')
}
