'use client'

/**
 * Easy schedule picker: click the field, a calendar opens, click a date,
 * choose the time, done. No typing a date by hand.
 *
 * The value in and out is the exact instant (ISO string) that gets stored.
 * What the user sees and picks is wall-clock time in `timeZone`, and the
 * zone is written on the field so there is never a silent UTC surprise.
 */
import { useMemo, useState } from 'react'
import {
  formatInZone,
  wallPartsInZone,
  zonedWallTimeToInstant,
  zoneLabel,
  type WallParts,
} from '@/lib/time/zoned'

interface SchedulePickerProps {
  /** ISO instant, or '' when nothing is picked yet. */
  value: string
  onChange: (isoInstant: string) => void
  /** IANA zone the picked wall time is read in. */
  timeZone: string
}

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]
const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

/** Weekday (0=Sunday) of a calendar date; pure calendar maths, no zone. */
function weekdayOf(year: number, month: number, day: number): number {
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay()
}

export function SchedulePicker({ value, onChange, timeZone }: SchedulePickerProps) {
  const [open, setOpen] = useState(false)
  const nowParts = wallPartsInZone(new Date(), timeZone)
  const picked: WallParts | null = value
    ? wallPartsInZone(new Date(value), timeZone)
    : null
  // Which month the calendar is showing; starts on the picked (or current) month.
  const [view, setView] = useState(() => ({
    year: (picked ?? nowParts).year,
    month: (picked ?? nowParts).month,
  }))

  const cells = useMemo(() => {
    const firstWeekday = weekdayOf(view.year, view.month, 1)
    const total = daysInMonth(view.year, view.month)
    const list: Array<number | null> = []
    for (let i = 0; i < firstWeekday; i++) list.push(null)
    for (let d = 1; d <= total; d++) list.push(d)
    return list
  }, [view])

  const emit = (parts: WallParts) => {
    onChange(zonedWallTimeToInstant(parts, timeZone).toISOString())
  }

  const pickDay = (day: number) => {
    const base = picked ?? { ...nowParts, hour: 9, minute: 0 }
    emit({ ...base, year: view.year, month: view.month, day })
  }

  const pickTime = (hour: number, minute: number) => {
    const base = picked ?? nowParts
    emit({ ...base, hour, minute })
  }

  const quick = (addDays: number, hour: number, minute: number) => {
    const base = new Date(
      Date.UTC(nowParts.year, nowParts.month - 1, nowParts.day + addDays),
    )
    const parts: WallParts = {
      year: base.getUTCFullYear(),
      month: base.getUTCMonth() + 1,
      day: base.getUTCDate(),
      hour,
      minute,
    }
    setView({ year: parts.year, month: parts.month })
    emit(parts)
  }

  const moveMonth = (delta: number) => {
    setView((v) => {
      const next = new Date(Date.UTC(v.year, v.month - 1 + delta, 1))
      return { year: next.getUTCFullYear(), month: next.getUTCMonth() + 1 }
    })
  }

  const hour12 = picked ? picked.hour % 12 || 12 : 9
  const ampm = picked && picked.hour >= 12 ? 'PM' : 'AM'
  const minute = picked ? picked.minute : 0

  const selectClass =
    'rounded-lg border border-border bg-bg2 px-2 py-1.5 text-sm text-ink outline-none focus:border-accent'

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-3 rounded-lg border border-border bg-bg2 px-3 py-2.5 text-left text-sm text-ink hover:border-accent/50"
      >
        <span>
          {value ? (
            <>
              <span className="font-semibold">{formatInZone(new Date(value), timeZone)}</span>
              <span className="text-muted"> ({zoneLabel(timeZone)})</span>
            </>
          ) : (
            <span className="text-muted">Click to choose a date and time</span>
          )}
        </span>
        <span aria-hidden="true" className="text-muted">{open ? '▾' : '›'}</span>
      </button>

      {open && (
        <div className="mt-2 rounded-xl border border-border bg-bg2 p-3">
          <div className="mb-2 flex flex-wrap gap-2">
            {(
              [
                ['Today, 6 PM', () => quick(0, 18, 0)],
                ['Tomorrow, 9 AM', () => quick(1, 9, 0)],
                ['Tomorrow, 6 PM', () => quick(1, 18, 0)],
              ] as const
            ).map(([label, run]) => (
              <button
                key={label}
                type="button"
                onClick={run}
                className="rounded-full border border-border px-3 py-1 text-xs font-semibold text-ink hover:border-accent hover:text-accent"
              >
                {label}
              </button>
            ))}
          </div>

          <div className="mb-1 flex items-center justify-between">
            <button
              type="button"
              onClick={() => moveMonth(-1)}
              aria-label="Previous month"
              className="rounded-lg px-2 py-1 text-sm text-muted hover:text-ink"
            >
              ‹
            </button>
            <span className="text-sm font-semibold text-ink">
              {MONTHS[view.month - 1]} {view.year}
            </span>
            <button
              type="button"
              onClick={() => moveMonth(1)}
              aria-label="Next month"
              className="rounded-lg px-2 py-1 text-sm text-muted hover:text-ink"
            >
              ›
            </button>
          </div>

          <div className="grid grid-cols-7 gap-1 text-center">
            {WEEKDAYS.map((d) => (
              <span key={d} className="py-1 text-xs font-semibold text-muted">
                {d}
              </span>
            ))}
            {cells.map((day, i) => {
              if (day === null) return <span key={`blank-${i}`} />
              const isPicked =
                picked !== null &&
                picked.year === view.year &&
                picked.month === view.month &&
                picked.day === day
              const isToday =
                nowParts.year === view.year &&
                nowParts.month === view.month &&
                nowParts.day === day
              return (
                <button
                  key={day}
                  type="button"
                  onClick={() => pickDay(day)}
                  aria-pressed={isPicked}
                  className={`rounded-lg py-1.5 text-sm ${
                    isPicked
                      ? 'bg-accent font-bold text-white'
                      : isToday
                        ? 'font-bold text-accent hover:bg-accent/10'
                        : 'text-ink hover:bg-accent/10'
                  }`}
                >
                  {day}
                </button>
              )
            })}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-ink">Time</span>
            <select
              aria-label="Hour"
              className={selectClass}
              value={hour12}
              onChange={(e) => {
                const h = Number(e.target.value) % 12
                pickTime(ampm === 'PM' ? h + 12 : h, minute)
              }}
            >
              {Array.from({ length: 12 }, (_, i) => i + 1).map((h) => (
                <option key={h} value={h}>
                  {h}
                </option>
              ))}
            </select>
            <span aria-hidden="true" className="text-muted">:</span>
            <select
              aria-label="Minute"
              className={selectClass}
              value={minute}
              onChange={(e) => pickTime(picked ? picked.hour : 9, Number(e.target.value))}
            >
              {[...new Set([0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, minute])].sort((a, b) => a - b).map((m) => (
                <option key={m} value={m}>
                  {String(m).padStart(2, '0')}
                </option>
              ))}
            </select>
            <select
              aria-label="AM or PM"
              className={selectClass}
              value={ampm}
              onChange={(e) => {
                const h = hour12 % 12
                pickTime(e.target.value === 'PM' ? h + 12 : h, minute)
              }}
            >
              <option value="AM">AM</option>
              <option value="PM">PM</option>
            </select>
            <span className="text-xs text-muted">({zoneLabel(timeZone)})</span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="ml-auto rounded-lg bg-accent px-4 py-1.5 text-sm font-semibold text-white"
            >
              Done
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
