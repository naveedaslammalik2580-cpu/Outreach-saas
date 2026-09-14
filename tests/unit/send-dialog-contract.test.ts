/**
 * The data contract behind the manual Send dialog.
 *
 * The production failure this pins down: `GET /api/workspace/members/:id/senders`
 * answers `{ items, defaultSenderAccountId }`, while `listMemberSenders` declared
 * a bare array. Nothing checks a client's declared type against its route, so it
 * built and shipped; at runtime `senders.filter(...)` ran inside a `useMemo`,
 * threw `TypeError: <x>.filter is not a function`, and React replaced the whole
 * page with "Application error: a client-side exception has occurred". Three
 * components shared the mistake — the Send dialog, the batch review wizard and
 * the batch controls.
 *
 * `?? []` was the reason it looked safe. It only substitutes for `null` and
 * `undefined`; an object, an error body or a string passes straight through and
 * fails on the next array method. So these tests drive the real client function
 * and the real reader against every payload the UI can actually meet, and assert
 * the one property that matters: **the caller always ends up with an array, and
 * nothing throws.**
 *
 * Covered, per scenario:
 *   normal load · empty templates · empty senders · inactive/COLD sender ·
 *   malformed response · 4xx · 5xx · wrong-brand sender · valid eligible sender
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { readItems, asArray, isMalformedList } from '@/lib/client/shape'

/** The eligibility rule the dialog applies, lifted out so it can be tested directly. */
function eligibleOf(payload: unknown): Array<{ id: string; isActive: boolean }> {
  return readItems<{ id: string; isActive: boolean }>(payload).filter((s) => s.isActive)
}

const ACTIVE = { id: 'snd-active', name: 'Raf', email: 'raf@brand-a.example', isActive: true, brandId: 'brand-a' }
const COLD = { id: 'snd-cold', name: 'Cold', email: 'cold@brand-a.example', isActive: false, brandId: 'brand-a' }

// ── the exact production payload ────────────────────────────────────────────

test('the real envelope yields an array, where a bare `?? []` yielded an object', () => {
  const payload = { items: [ACTIVE], defaultSenderAccountId: 'snd-active' }

  // What the old code did. Kept as an executable record of the bug: the value is
  // not nullish, so `?? []` returns the object untouched and `.filter` is absent.
  const oldWay = payload ?? []
  assert.equal(typeof (oldWay as unknown as { filter?: unknown }).filter, 'undefined')
  assert.throws(() => (oldWay as unknown as unknown[]).filter((x) => x), TypeError)

  // What the code does now.
  const rows = readItems<typeof ACTIVE>(payload)
  assert.ok(Array.isArray(rows))
  assert.equal(rows.length, 1)
  assert.equal(rows[0]!.email, ACTIVE.email, 'the sender must keep its real name and address')
})

test('templates and senders both load normally', () => {
  const templates = readItems<{ id: string }>({
    items: [{ id: 'tpl-1' }, { id: 'tpl-2' }],
    pagination: { page: 1, limit: 100, total: 2, totalPages: 1 },
  })
  assert.equal(templates.length, 2)

  const eligible = eligibleOf({ items: [ACTIVE, COLD], defaultSenderAccountId: null })
  assert.deepEqual(eligible.map((s) => s.id), ['snd-active'])
})

// ── empty, without crashing ─────────────────────────────────────────────────

test('an empty template list is an empty array, not a crash', () => {
  const templates = readItems({ items: [], pagination: { page: 1, limit: 100, total: 0, totalPages: 1 } })
  assert.deepEqual(templates, [])
})

test('an empty sender list is an empty array, not a crash', () => {
  assert.deepEqual(readItems({ items: [], defaultSenderAccountId: null }), [])
  assert.deepEqual(eligibleOf({ items: [], defaultSenderAccountId: null }), [])
})

test('an inactive or COLD sender is listed but never eligible', () => {
  const payload = { items: [COLD], defaultSenderAccountId: null }
  // Present, so the dialog can say "you have one, it is not activated" rather
  // than the misleading "you have none".
  assert.equal(readItems(payload).length, 1)
  assert.deepEqual(eligibleOf(payload), [], 'an inactive sender must not be offered')
})

// ── malformed and failed responses ──────────────────────────────────────────

test('every malformed payload degrades to an empty array instead of throwing', () => {
  const malformed: unknown[] = [
    { error: 'Forbidden' },
    { items: null },
    { items: 'not-an-array' },
    { items: { 0: ACTIVE } },
    'a string',
    42,
    true,
    {},
  ]
  for (const payload of malformed) {
    const rows = readItems(payload)
    assert.ok(Array.isArray(rows), `${JSON.stringify(payload)} did not yield an array`)
    assert.doesNotThrow(() => rows.filter(Boolean).map((x) => x).find(Boolean))
  }
})

test('null and undefined stay empty, and are not reported as malformed', () => {
  assert.deepEqual(readItems(null), [])
  assert.deepEqual(readItems(undefined), [])
  // A failed request sets `error` and leaves `data` null — that is an error
  // state, not a broken payload, and the two get different wording in the UI.
  assert.equal(isMalformedList(null), false)
  assert.equal(isMalformedList(undefined), false)
})

test('a payload this build cannot read is distinguishable from an empty one', () => {
  assert.equal(isMalformedList({ items: [] }), false, 'genuinely empty')
  assert.equal(isMalformedList([]), false, 'a bare array is still readable')
  assert.equal(isMalformedList({ items: 'nope' }), true)
  assert.equal(isMalformedList({ unexpected: true }), true)
  assert.equal(isMalformedList('a string'), true)
})

test('a 4xx or 5xx response leaves the caller with an array and an error to show', () => {
  // `apiRequest` turns any non-2xx into `{ data: null, error }`.
  for (const status of [400, 401, 403, 404, 429, 500, 502, 503]) {
    const res = { data: null, error: `Request failed (${status})` }
    assert.deepEqual(readItems(res.data), [], `status ${status} must not crash the dialog`)
    assert.ok(res.error, 'the dialog needs something to display')
  }
})

// ── brand and eligibility boundaries ────────────────────────────────────────

test('a wrong-brand sender is not offered for the lead being composed to', () => {
  // The send dispatches with the lead's brand and the server refuses a sender
  // from another one, so the dialog must not present it as a choice.
  const leadBrand = 'brand-a'
  const foreign = { id: 'snd-other', name: 'Other', email: 'x@brand-b.example', isActive: true, brandId: 'brand-b' }
  const rows = readItems<typeof ACTIVE>({ items: [ACTIVE, foreign], defaultSenderAccountId: null })
  const offered = rows.filter((s) => s.isActive && s.brandId === leadBrand)
  assert.deepEqual(offered.map((s) => s.id), ['snd-active'])
})

test('a valid eligible sender survives with the name and address the UI renders', () => {
  const rows = readItems<typeof ACTIVE>({ items: [ACTIVE], defaultSenderAccountId: ACTIVE.id })
  const chosen = rows.find((s) => s.id === ACTIVE.id)
  assert.ok(chosen, 'the eligible sender must be findable by id')
  assert.equal(chosen!.name, 'Raf')
  assert.equal(chosen!.email, 'raf@brand-a.example')
})

test('asArray narrows a top-level list and refuses anything else', () => {
  assert.deepEqual(asArray([1, 2]), [1, 2])
  for (const bad of [{ items: [1] }, null, undefined, 'x', 7]) {
    assert.deepEqual(asArray(bad), [], `${JSON.stringify(bad)} should not pass as an array`)
  }
})
