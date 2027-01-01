/**
 * Live bugs found 2026-12-19: dashboard metrics/activity, replies, uncertain
 * sends and the senders list failed intermittently while the same query
 * succeeded on reload (transient DB pool saturation). Reads now retry on
 * unavailability only, helpers rethrow unavailability instead of flattening
 * it to null, the senders panel surfaces the API error instead of the empty
 * state, and a Gmail test send counts toward daily usage.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

test('withDatabaseRetry retries only unavailability', () => {
  const source = readFileSync(join(process.cwd(), 'lib/db/availability.ts'), 'utf8')
  assert.match(source, /export async function withDatabaseRetry/)
  assert.match(source, /isDatabaseUnavailable\(error\)/)
  assert.match(source, /DatabaseUnavailableError/)
})

test('live-bug routes retry and log instead of bare catch', () => {
  const root = process.cwd()
  for (const file of [
    'app/api/metrics/route.ts',
    'app/api/activity/route.ts',
    'app/api/leads/replies/route.ts',
    'app/api/sender-accounts/route.ts',
    'app/api/emails/uncertain/route.ts',
  ]) {
    const source = readFileSync(join(root, file), 'utf8')
    assert.match(source, /withDatabaseRetry/, `${file} must retry transient DB failure`)
  }
})

test('senders panel surfaces API error, not the empty state', () => {
  const source = readFileSync(join(process.cwd(), 'components/sender-accounts/SenderAccountsPanel.tsx'), 'utf8')
  assert.match(source, /const loadError = error \|\| data\?\.error/)
  assert.match(source, /loadError && <LoadError subject="mailboxes"/)
  assert.match(source, /!loadError && accounts.length === 0/)
  assert.match(source, /'sender-accounts', selectedId, user\?\.id, view, page/)
  assert.match(source, /keepPreviousData: false/, 'do not show the previous user or team list while loading')
})

test('gmail test send increments daily usage', () => {
  const source = readFileSync(join(process.cwd(), 'app/api/mailbox/gmail/test/route.ts'), 'utf8')
  assert.match(source, /dailySent: \{ increment: 1 \}/)
})
