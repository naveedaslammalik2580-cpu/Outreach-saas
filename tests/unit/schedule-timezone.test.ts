import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  formatInZone,
  resolveScheduleZone,
  wallPartsInZone,
  zonedWallTimeToInstant,
} from '../../lib/time/zoned'

const read = (...parts: string[]) =>
  readFileSync(path.join(process.cwd(), ...parts), 'utf8')

test('a picked Karachi wall time stores the exact instant', () => {
  // 6:05 PM in Karachi (UTC+5) is 13:05 UTC — the hour the old UTC-labelled
  // display hid from the user.
  const instant = zonedWallTimeToInstant(
    { year: 2026, month: 12, day: 20, hour: 18, minute: 5 },
    'Asia/Karachi',
  )
  assert.equal(instant.toISOString(), '2026-12-20T13:05:00.000Z')
  assert.deepEqual(wallPartsInZone(instant, 'Asia/Karachi'), {
    year: 2026,
    month: 12,
    day: 20,
    hour: 18,
    minute: 5,
  })
  assert.match(formatInZone(instant, 'Asia/Karachi'), /6:05 PM/)
})

test('wall time conversion holds across DST zones', () => {
  // New York in July is UTC-4; in January UTC-5.
  assert.equal(
    zonedWallTimeToInstant(
      { year: 2026, month: 7, day: 1, hour: 9, minute: 0 },
      'America/New_York',
    ).toISOString(),
    '2026-07-01T13:00:00.000Z',
  )
  assert.equal(
    zonedWallTimeToInstant(
      { year: 2026, month: 1, day: 15, hour: 9, minute: 0 },
      'America/New_York',
    ).toISOString(),
    '2026-01-15T14:00:00.000Z',
  )
})

test('schedule zone: set workspace zone wins, default UTC falls back to browser', () => {
  assert.equal(resolveScheduleZone('Asia/Karachi', 'Europe/London'), 'Asia/Karachi')
  assert.equal(resolveScheduleZone('UTC', 'Asia/Karachi'), 'Asia/Karachi')
  assert.equal(resolveScheduleZone(undefined, 'Asia/Karachi'), 'Asia/Karachi')
  assert.equal(resolveScheduleZone('Not/AZone', 'Asia/Karachi'), 'Asia/Karachi')
  assert.equal(resolveScheduleZone(undefined, undefined), 'UTC')
})

test('wizard uses the calendar picker and stores the instant, not a sliced string', () => {
  const wizard = read('components', 'batches', 'BatchReviewWizard.tsx')
  assert.ok(wizard.includes('SchedulePicker'))
  assert.ok(!wizard.includes('datetime-local'))
  assert.ok(!wizard.includes('scheduledAt.slice'))
  assert.ok(wizard.includes('resolveScheduleZone'))
  const picker = read('components', 'batches', 'SchedulePicker.tsx')
  assert.ok(picker.includes('zonedWallTimeToInstant'))
  assert.ok(picker.includes('zoneLabel(timeZone)'))
})

test('follow-ups format planned time in the labelled zone', () => {
  const list = read('components', 'followups', 'AutomatedStepsList.tsx')
  assert.ok(list.includes('formatInZone(new Date(step.plannedAt)'))
  assert.ok(!list.includes("from 'date-fns'"))
})

test('workspace timezone is settable and validated as IANA', () => {
  const panel = read('components', 'settings', 'WorkspaceSettingsPanel.tsx')
  assert.ok(panel.includes('workspace-timezone'))
  const validation = read('lib', 'api', 'validation.ts')
  assert.ok(validation.includes('timezone: z'))
  assert.ok(validation.includes("new Intl.DateTimeFormat('en-US', { timeZone: zone })"))
})
