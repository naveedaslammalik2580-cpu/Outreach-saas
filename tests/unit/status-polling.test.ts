/**
 * Which screens refresh themselves, and which deliberately do not.
 *
 * Opens, replies and bounces are recorded by a tracking pixel or a provider
 * webhook — outside the browser, with nothing in the page to trigger a
 * revalidation. Those screens poll. Screens whose data only changes when
 * someone in the page changes it do not, so polling cannot creep across the
 * whole app one page at a time.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import { OVERVIEW_POLLING, STATUS_POLLING, STATUS_REFRESH_MS } from '@/lib/client/polling'

const ROOT = path.resolve(__dirname, '..', '..', '..')
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8')

/** Screens where a change arrives on its own and matters promptly. */
const POLLED = [
  'app/leads/[id]/page.tsx',
  'components/emails/EmailHistoryPanel.tsx',
  'app/replies/page.tsx',
  'components/activity/RecentActivity.tsx',
  'components/notifications/NotificationBell.tsx',
]

/** Screens that change only when someone in the page changes them. */
const NOT_POLLED = [
  'app/settings/page.tsx',
  'components/settings/TeamPanel.tsx',
  'components/settings/WorkspaceSettingsPanel.tsx',
  'components/templates/TemplatesPanel.tsx',
  'components/sender-accounts/SenderAccountsPanel.tsx',
]

test('the refresh interval is 30 seconds', () => {
  assert.equal(STATUS_REFRESH_MS, 30_000)
  assert.deepEqual({ ...STATUS_POLLING }, { refreshInterval: 30_000 })
})

test('dashboard reports refresh once per minute while activity keeps its short interval', () => {
  assert.equal(OVERVIEW_POLLING.refreshInterval, 60_000)
  for (const file of ['app/dashboard/page.tsx', 'app/dashboard/reports/page.tsx', 'components/dashboard/MyPerformance.tsx']) {
    assert.match(read(file), /OVERVIEW_POLLING,/)
  }
})

test('status screens poll through the shared setting', () => {
  for (const file of POLLED) {
    const source = read(file)
    assert.match(source, /from '@\/lib\/client\/polling'/, `${file} does not import the polling setting`)
    assert.match(source, /STATUS_POLLING,/, `${file} imports the setting but never passes it to useSWR`)
  }
})

test('the lead page polls both the lead and its email history', () => {
  // Two separate hooks: the status badges come from the second one, so polling
  // only the lead would leave the email history stale.
  const source = read('app/leads/[id]/page.tsx')
  assert.equal(source.match(/STATUS_POLLING,/g)?.length, 2)
})

test('the bell polls the unread count, not just the open panel', () => {
  const source = read('components/notifications/NotificationBell.tsx')
  const count = source.slice(source.indexOf('notifications-unread'))
  assert.match(count.slice(0, 200), /STATUS_POLLING/, 'the unread badge must refresh on its own')
})

test('settings, templates and sender accounts are left alone', () => {
  for (const file of NOT_POLLED) {
    assert.doesNotMatch(read(file), /refreshInterval|client\/polling/, `${file} should not poll`)
  }
})

test('no page hard-codes its own interval instead of the shared one', () => {
  for (const file of [...POLLED, ...NOT_POLLED]) {
    assert.doesNotMatch(read(file), /refreshInterval:\s*\d+/, `${file} sets a bare interval`)
  }
})
