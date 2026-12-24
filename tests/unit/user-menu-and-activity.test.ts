/**
 * The account menu, the sidebar footer, and the Activity feed.
 *
 *   - The sidebar has no footer: account name, email and sign-out moved to the
 *     avatar menu in the top bar. The wordmark is the link to the landing page.
 *   - The Activity page was empty because it read `ActivityLog` only, which the
 *     email pipeline never writes. The feed is now built from `EmailLog`
 *     (sends, opens, bounces), `LeadReply` and `ActivityLog`, scoped exactly like
 *     the rest of the app: admins see the workspace, members see their own.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import { createHarness, type Harness } from './helpers/service-harness'
import type { Actor } from '@/lib/server/authz'

const ROOT = path.resolve(__dirname, '..', '..', '..')
// Normalize CRLF/CR to LF: on Windows checkouts source files carry \r\n, and
// multi-line regexes over source must not depend on that (see 5788b48).
const read = (...p: string[]) => fs.readFileSync(path.join(ROOT, ...p), 'utf8').replace(/\r\n?/g, '\n')

// ── sidebar and account menu ────────────────────────────────────────────────

test('the sidebar has no account footer, for any role', () => {
  const sidebar = read('components', 'layout', 'Sidebar.tsx')
  assert.ok(!/Sign out/.test(sidebar), 'Sign out is still in the sidebar')
  assert.ok(!/Home page/.test(sidebar), 'the Home page link is still in the sidebar')
  assert.ok(!/user\.email|user\.name/.test(sidebar), 'the user’s name or email is still in the sidebar')
  assert.ok(!/logout/.test(sidebar))
})

test('the sidebar wordmark links to the landing page, outside any role check', () => {
  const sidebar = read('components', 'layout', 'Sidebar.tsx')
  const wordmark = sidebar.match(/<Link\s+href="\/"[\s\S]*?Tetra<span className="text-accent">magnet<\/span>\s*<\/Link>/)
  assert.ok(wordmark, 'the "outreach" wordmark is not a link to /')
  const before = sidebar.slice(0, sidebar.indexOf(wordmark[0]))
  assert.ok(!/isAdmin && \($/.test(before.trimEnd()), 'the wordmark link must not depend on the role')
})

test('the top bar opens the account menu from the avatar', () => {
  const topBar = read('components', 'layout', 'TopBar.tsx')
  assert.match(topBar, /<UserMenu \/>/)
  const menu = read('components', 'layout', 'UserMenu.tsx')
  assert.match(menu, /\{user\.name\}/, 'the menu must show the display name')
  assert.match(menu, /\{user\.email\}/, 'the menu must show the email')
  assert.match(menu, />\s*\{signingOut \? 'Signing out…' : 'Sign out'\}\s*</, 'no Sign out button')
  assert.match(menu, /await logout\(\)[\s\S]{0,240}router\.replace\('\/login\?session=expired'\)/, 'sign out must redirect to /login')
  // Outside click, Escape and route change are handled by the shared overlay hook.
  assert.match(menu, /useAnchoredOverlay\(/)
  assert.ok(!/isAdmin/.test(menu), 'the account menu must not depend on the role')
})

test('the shared overlay closes on an outside pointer press', () => {
  const hook = read('components', 'ui', 'useAnchoredOverlay.ts')
  assert.match(hook, /document\.addEventListener\('pointerdown', outside\)/)
  assert.match(hook, /!panel\.contains\(event\.target as Node\) && !trigger\.contains\(event\.target as Node\)\) close\(\)/)
})

// ── activity feed ───────────────────────────────────────────────────────────

const admin: Actor = { userId: 'admin1', workspaceId: 'ws1', role: 'ADMIN' as never, email: 'a@example.invalid', name: 'Ada', isAdmin: true }
const member: Actor = { userId: 'u1', workspaceId: 'ws1', role: 'USER' as never, email: 'u1@example.invalid', name: 'Una', isAdmin: false }

async function seed(): Promise<Harness> {
  const h = createHarness()
  const p = h.prisma
  await p.workspace.create({ data: { id: 'ws1', name: 'W', timezone: 'UTC', emailProvider: 'auto' } })
  for (const b of ['b1', 'b2']) await p.brand.create({ data: { id: b, workspaceId: 'ws1', name: `Brand ${b}`, slug: b } })
  for (const [id, name, role] of [['admin1', 'Ada', 'ADMIN'], ['u1', 'Una', 'USER'], ['u2', 'Ubi', 'USER']]) {
    await p.user.create({ data: { id: id!, name: name!, email: `${id}@example.invalid`, role: role!, workspaceId: 'ws1' } })
  }
  const at = (h: number) => new Date(Date.UTC(2026, 8, 15, h))
  const log = (id: string, owner: string, brand: string, o: Record<string, unknown>) => p.emailLog.create({ data: {
    id, workspaceId: 'ws1', brandId: brand, leadId: `lead-${owner}`, sentById: owner, ownerId: owner, to: 'x',
    subject: `Subject ${id}`, body: 'b', status: 'SENT', outcome: 'ACCEPTED', source: 'MANUAL',
    openedAt: null, bouncedAt: null, createdAt: at(1), ...o,
  } })
  await log('e-u1-sent', 'u1', 'b1', { createdAt: at(2) })
  await log('e-u1-opened', 'u1', 'b1', { createdAt: at(3), openedAt: at(8) })
  await log('e-u1-failed', 'u1', 'b1', { createdAt: at(4), outcome: 'FAILED', status: 'FAILED' })
  await log('e-u2-bounced', 'u2', 'b1', { createdAt: at(5), bouncedAt: at(9) })
  await log('e-u1-b2', 'u1', 'b2', { createdAt: at(6) })
  await log('e-transactional', 'u1', 'b1', { createdAt: at(10), source: 'TRANSACTIONAL' })

  await p.leadReply.create({ data: { id: 'r-u2', workspaceId: 'ws1', brandId: 'b1', leadId: 'lead-u2', fromEmail: 'x', bodyText: 't', subject: 'Re: hi', receivedAt: at(7), source: 'PROVIDER', providerMessageId: 'pm-1' } })
  await p.activityLog.create({ data: { id: 'act-u1', workspaceId: 'ws1', userId: 'u1', brandId: 'b1', action: 'batch_approved', description: 'Approved batch', createdAt: at(11) } })
  await p.activityLog.create({ data: { id: 'act-ws', workspaceId: 'ws1', userId: 'admin1', brandId: null, action: 'MEMBER_ADDED', description: 'Added Ubi', createdAt: at(12) } })
  return h
}

const feed = (h: Harness) => h.load<typeof import('@/lib/server/activityFeed')>('lib/server/activityFeed.js').activityFeed

test('an admin sees sends, opens, bounces, replies and events across the workspace, newest first', async () => {
  const h = await seed()
  const entries = await feed(h)(admin, ['b1', 'b2'])
  assert.deepEqual(entries.map((e) => e.id), [
    'event:act-ws',
    'event:act-u1',
    'email_bounced:e-u2-bounced',
    'email_opened:e-u1-opened',
    'reply_received:r-u2',
    'email_sent:e-u1-b2',
    'email_sent:e-u2-bounced',
    'email_failed:e-u1-failed',
    'email_sent:e-u1-opened',
    'email_sent:e-u1-sent',
  ])
  const kinds = new Set(entries.map((e) => e.kind))
  for (const k of ['email_sent', 'email_failed', 'email_opened', 'email_bounced', 'reply_received', 'event']) {
    assert.ok(kinds.has(k as never), `missing ${k}`)
  }
  assert.equal(entries.find((e) => e.id === 'event:act-u1')!.action, 'Batch approved')
  assert.ok(!entries.some((e) => e.id.includes('transactional')), 'account mail is not outreach activity')
})

test('a member sees only their own mail and their own events', async () => {
  const h = await seed()
  const ids = (await feed(h)(member, ['b1', 'b2'])).map((e) => e.id)
  assert.ok(ids.includes('email_sent:e-u1-sent'))
  assert.ok(ids.includes('email_opened:e-u1-opened'))
  assert.ok(ids.includes('event:act-u1'))
  assert.ok(!ids.some((id) => id.includes('e-u2')), 'another member’s email appeared')
  assert.ok(!ids.includes('event:act-ws'), 'an admin’s workspace event appeared for a member')
})

test('the brand filter and the limit are respected', async () => {
  const h = await seed()
  const onlyB2 = await feed(h)(admin, ['b2'], { includeWorkspaceEvents: false })
  assert.deepEqual(onlyB2.map((e) => e.id), ['email_sent:e-u1-b2'])
  assert.equal((await feed(h)(admin, ['b1', 'b2'], { limit: 3 })).length, 3)
})

test('the route serves the combined feed', () => {
  const route = read('app', 'api', 'activity', 'route.ts')
  assert.match(route, /activityFeed\(actor, scopedBrandIds\(brandCtx\)/)
  assert.ok(!/getActivityByUser|getActivityByWorkspace/.test(route), 'the route still reads ActivityLog alone')
})
