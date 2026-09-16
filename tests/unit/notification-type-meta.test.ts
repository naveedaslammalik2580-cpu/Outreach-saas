/**
 * Every notification the server can create must be renderable by the UI.
 *
 * The production outage this pins down: `/notifications` showed "Application
 * error: a client-side exception has occurred" for every admin and member.
 * `NotificationList` did `NOTIFICATION_TYPE_META[n.type].icon`, and the database
 * held rows whose `type` had no entry in that table — so the lookup returned
 * `undefined`, `.icon` threw inside a `.map`, and React tore down the page.
 *
 * Two separate things went wrong, and these tests cover both:
 *
 *   - **The table fell behind the server.** `EMAIL_SENT` was added to the
 *     dispatcher without a matching entry. A test that inspects what the server
 *     actually emits, rather than a hand-maintained list, is what catches that.
 *   - **The lookup had no floor.** The table is typed
 *     `Record<NotificationType, …>`, so TypeScript believed every lookup
 *     succeeds — but `type` arrives from a `String` column. The accessor must
 *     return something for any string, so a future omission degrades instead of
 *     crashing.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import {
  NOTIFICATION_TYPES,
  NOTIFICATION_TYPE_META,
  notificationTypeMeta,
} from '@/lib/workflow/types'

/** Repository root, resolved from the compiled test's location. */
const ROOT = path.resolve(__dirname, '..', '..', '..')

/**
 * Every `type: '...'` literal passed to the notification service.
 *
 * Both `lib/server` and `lib/db` are scanned: `recordEmailOpen` raises
 * EMAIL_OPENED from the database layer, which a server-only scan would miss —
 * the very blind spot that let EMAIL_SENT reach production unrenderable.
 */
function typesEmittedByServer(): string[] {
  const found = new Set<string>()
  for (const dirName of [['lib', 'server'], ['lib', 'db']]) {
    const dir = path.join(ROOT, ...dirName)
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.ts')) continue
      const source = fs.readFileSync(path.join(dir, file), 'utf8')
      for (const match of source.matchAll(/\btype:\s*'([A-Z][A-Z0-9_]+)'/g)) {
        found.add(match[1]!)
      }
    }
  }
  return [...found].sort()
}

test('every notification type the server emits has display metadata', () => {
  const known = new Set<string>(NOTIFICATION_TYPES)
  const emitted = typesEmittedByServer()
  assert.ok(emitted.length > 0, 'found no emitted notification types — the scan itself is broken')

  const missing = emitted.filter((t) => !known.has(t))
  assert.deepEqual(
    missing,
    [],
    `the server emits notification types the UI cannot render: ${missing.join(', ')}. ` +
      'Add each to NOTIFICATION_TYPES and NOTIFICATION_TYPE_META in lib/workflow/types.ts.',
  )
})

test('EMAIL_SENT, the type that caused the outage, renders with a real label', () => {
  const meta = notificationTypeMeta('EMAIL_SENT')
  assert.equal(meta.label, 'Email sent')
  assert.ok(meta.icon, 'EMAIL_SENT must have an icon')
})

test('the stored types that had no entry now render properly', () => {
  // All three were present in production data without metadata.
  for (const type of ['BATCH_PAUSED', 'SENDER_WARMUP', 'LEAD_REPLIED']) {
    const meta = notificationTypeMeta(type)
    assert.notEqual(meta.label, 'Notification', `${type} fell through to the generic fallback`)
  }
})

test('an unknown type returns a fallback instead of undefined', () => {
  for (const type of ['SOMETHING_NEW', '', 'lowercase_type', '__proto__', 'constructor', 'toString']) {
    const meta = notificationTypeMeta(type)
    assert.ok(meta, `${JSON.stringify(type)} returned nothing`)
    // The exact dereferences the render path performs must not throw.
    assert.doesNotThrow(() => `${meta.icon}${meta.label}${meta.severity}`)
    assert.equal(typeof meta.icon, 'string', `${JSON.stringify(type)} produced no icon`)
    assert.equal(typeof meta.label, 'string')
  }
})

test('every listed type has a complete entry', () => {
  for (const type of NOTIFICATION_TYPES) {
    const meta = NOTIFICATION_TYPE_META[type]
    assert.ok(meta, `${type} is listed but has no metadata`)
    assert.ok(meta.label && meta.icon && meta.severity, `${type} has an incomplete entry`)
  }
})

test('the render path uses the safe accessor, not a raw index', () => {
  // Source-level guard. The raw form is what shipped the outage; this keeps it
  // from being reintroduced in the one component that renders stored rows.
  const source = fs.readFileSync(
    path.join(ROOT, 'components', 'notifications', 'NotificationList.tsx'),
    'utf8',
  )
  assert.ok(!/NOTIFICATION_TYPE_META\s*\[/.test(source),
    'NotificationList indexes NOTIFICATION_TYPE_META directly; use notificationTypeMeta()')
  assert.match(source, /notificationTypeMeta\(/)
})
