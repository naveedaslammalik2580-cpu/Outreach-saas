/**
 * Fourteen sidebar pages became seven: list pages are now tabs of Outreach,
 * Resources and Settings, the activity feed is a dashboard section, and
 * Notifications is reached from the bell. Old URLs redirect to the new tabs.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '..', '..', '..')
const read = (...p: string[]) => fs.readFileSync(path.join(ROOT, ...p), 'utf8')
const exists = (...p: string[]) => fs.existsSync(path.join(ROOT, ...p))

// ── redirects ───────────────────────────────────────────────────────────────

type Redirect = { source: string; destination: string; permanent: boolean }

async function redirects(): Promise<Redirect[]> {
  const config = require(path.join(ROOT, 'next.config.js')) as { redirects: () => Promise<Redirect[]> }
  return config.redirects()
}

test('every old list URL redirects to its new tab', async () => {
  const expected: Record<string, string> = {
    '/batches': '/outreach?tab=batches',
    '/campaigns': '/outreach?tab=batches',
    '/followups': '/outreach?tab=follow-ups',
    '/emails': '/outreach?tab=email-history',
    '/templates': '/resources?tab=templates',
    '/sender-accounts': '/resources?tab=senders',
    '/signatures': '/resources?tab=signatures',
    '/brands': '/settings?tab=brands',
    '/team-performance': '/settings?tab=performance',
    '/activity': '/dashboard/reports',
  }
  const bySource = new Map((await redirects()).map((r) => [r.source, r.destination]))
  for (const [source, destination] of Object.entries(expected)) {
    assert.equal(bySource.get(source), destination, `${source} does not redirect to ${destination}`)
  }
  // The earlier redirect is kept.
  assert.equal(bySource.get('/admin/unmatched-replies'), '/replies?tab=unmatched')
})

test('redirects match the exact list path, so detail pages are untouched', async () => {
  for (const r of await redirects()) {
    assert.ok(!/[:*(]/.test(r.source), `${r.source} is a pattern and could swallow a detail page`)
  }
  assert.ok(exists('app', 'campaigns', '[id]', 'page.tsx'), 'the campaign detail page is gone')
  assert.ok(exists('app', 'batches', '[id]', 'page.tsx'), 'the batch detail page is gone')
  assert.ok(exists('app', 'leads', '[id]', 'page.tsx'), 'the lead detail page is gone')
})

test('the merged list pages no longer exist, so nothing competes with the redirects', () => {
  for (const dir of ['batches', 'campaigns', 'followups', 'emails', 'templates', 'sender-accounts', 'signatures',
    'brands', 'team-performance', 'activity']) {
    assert.ok(!exists('app', dir, 'page.tsx'), `app/${dir}/page.tsx still exists`)
  }
})

// ── sidebar ─────────────────────────────────────────────────────────────────

test('the sidebar lists Today, Leads, Outreach, Replies, Tasks, Email tools and Reports, with Settings for admins', () => {
  const sidebar = read('components', 'layout', 'Sidebar.tsx')
  const list = sidebar.slice(sidebar.indexOf('const NAV_ITEMS'), sidebar.indexOf('const SETTINGS_ITEM'))
  const hrefs = Array.from(list.matchAll(/href: '([^']+)'/g), (m) => m[1])
  assert.deepEqual(hrefs, ['/dashboard', '/leads', '/outreach', '/replies', '/dashboard/tasks', '/resources', '/dashboard/reports'])
  assert.match(sidebar, /const SETTINGS_ITEM: NavItem = \{ href: '\/settings'/)
  assert.ok(!/'\/notifications'/.test(sidebar), 'Notifications is reached from the bell, not the sidebar')
  assert.ok(!/ADMIN_ITEMS/.test(sidebar), 'the old admin list is back')
})

test('batch details highlight Outreach', () => {
  const sidebar = read('components', 'layout', 'Sidebar.tsx')
  assert.ok(sidebar.includes("also: ['/batches']"))
})

test('the bell links to the full notifications page', () => {
  const bell = read('components', 'notifications', 'NotificationBell.tsx')
  assert.match(bell, /href="\/notifications"[\s\S]{0,200}View all notifications/)
  assert.ok(exists('app', 'notifications', 'page.tsx'))
})

// ── tabs ────────────────────────────────────────────────────────────────────

test('TabLayout keeps the tab in the URL, pushes history, and renders only the active tab', () => {
  const source = read('components', 'ui', 'TabLayout.tsx')
  assert.match(source, /searchParams\.get\('tab'\)/, 'the active tab must come from the URL')
  assert.match(source, /router\.push\(/, 'changing tab must push a history entry so back/forward work')
  assert.match(source, /\{ scroll: false \}/)
  assert.match(source, /localStorage\.getItem\(key\)/, 'the last tab is not remembered')
  assert.match(source, /try \{ window\.localStorage\.setItem/, 'storage writes must survive blocked storage')
  assert.match(source, /\{active\.render\(\)\}/, 'only the active tab should render')
  assert.match(source, /<Suspense/, 'useSearchParams needs a Suspense boundary')
})

function tabIds(source: string): string[] {
  return Array.from(source.matchAll(/\{ id: '([^']+)', label:/g), (m) => m[1])
}

test('each merged page offers the specified tabs in order', () => {
  assert.deepEqual(tabIds(read('app', 'outreach', 'page.tsx')), ['batches', 'scheduled', 'follow-ups', 'email-history'])
  assert.deepEqual(tabIds(read('app', 'resources', 'page.tsx')), ['templates', 'senders', 'signatures'])
  assert.deepEqual(tabIds(read('app', 'settings', 'page.tsx')), ['brands', 'team', 'performance', 'settings'])
})

test('Email History is offered to admins only', () => {
  const page = read('app', 'outreach', 'page.tsx')
  assert.match(page, /\.\.\.\(isAdmin \? \[\{ id: 'email-history'/)
  const panel = read('components', 'emails', 'EmailHistoryPanel.tsx')
  assert.match(panel, /isAdmin \? \['admin-emails', userFilter\] : null/, 'a member must not request the email log')
  assert.match(panel, /if \(!isAdmin\) return null/)
})

test('Settings stays admin-only and renders no tab for a member', () => {
  const page = read('app', 'settings', 'page.tsx')
  assert.match(page, /if \(!loading && !isAdmin\) \{\s*router\.replace\('\/dashboard'\)/)
  assert.match(page, /if \(loading \|\| !isAdmin\) return null/)
})

// ── dashboard ───────────────────────────────────────────────────────────────

test('the dashboard shows Recent Activity: ten entries, then View all', () => {
  const dashboard = read('app', 'dashboard', 'reports', 'page.tsx')
  assert.match(dashboard, /<RecentActivity \/>/)
  assert.ok(dashboard.indexOf('<MetricsContent') < dashboard.indexOf('<RecentActivity />'), 'the feed belongs below the metrics')
  const feed = read('components', 'activity', 'RecentActivity.tsx')
  assert.match(feed, /const PREVIEW_COUNT = 10/)
  assert.match(feed, />Recent Activity</)
  assert.match(feed, /`View all \(\$\{entries\.length\}\)`/)
  assert.match(feed, /aria-expanded=\{expanded\}/)
})

test('dashboard cards link to the new tabs', () => {
  const dashboard = read('app', 'dashboard', 'page.tsx')
  assert.match(dashboard, /href="\/outreach\?tab=batches"/)
  assert.match(dashboard, /href="\/dashboard\/tasks"/)
  assert.ok(!dashboard.includes('/outreach?tab=follow-ups'))
  assert.match(read('components', 'followups', 'MyTasksPanel.tsx'), /id="tasks"/)
  for (const route of ['/resources?tab=senders', '/replies', '/outreach?tab=scheduled', '/leads']) {
    assert.ok(dashboard.includes('href="' + route + '"'))
  }
  assert.ok(!/href="\/(campaigns|followups)"/.test(dashboard))
})
