/**
 * UI overhaul: typography, top bar, profile photo, headings, leads actions,
 * simulated verify, brands page, reconciliation summary, unmatched-replies tab.
 *
 * Behaviour that has server consequences — avatar validation and storage, and
 * "mark all reviewed" staying inside the tenant boundary — is exercised against
 * the real modules. The purely presentational changes are pinned at source.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { Role } from '@prisma/client'

import { createHarness, type Harness } from './helpers/service-harness'
import { AVATAR_MAX_BYTES, validateAvatarDataUrl } from '@/lib/server/avatar'

const ROOT = path.resolve(__dirname, '..', '..', '..')
// Normalize CRLF/CR to LF: on Windows checkouts source files carry \r\n, and
// multi-line regexes over source must not depend on that (see 5788b48).
const read = (...p: string[]) => fs.readFileSync(path.join(ROOT, ...p), 'utf8').replace(/\r\n?/g, '\n')
const exists = (...p: string[]) => fs.existsSync(path.join(ROOT, ...p))

// ── 1. typography ───────────────────────────────────────────────────────────

test('Inter is loaded by next/font and is the default sans font', () => {
  const layout = read('app', 'layout.tsx')
  assert.match(layout, /import \{ Inter \} from 'next\/font\/google'/)
  assert.match(layout, /variable: '--font-inter'/)
  assert.match(layout, /<html lang="en" className=\{inter\.variable\}>/)
  const tailwind = read('tailwind.config.js')
  assert.match(tailwind, /sans: \['var\(--font-inter\)', 'Inter'/)
  assert.ok(!/Syne/.test(tailwind + layout), 'the unloaded Syne font is still referenced')
})

test('page titles, buttons and table headers use the typography scale', () => {
  assert.match(read('components', 'layout', 'TopBar.tsx'), /<h1 className="text-lg md:text-xl font-semibold/)
  const button = read('components', 'ui', 'Button.tsx')
  assert.match(button, /rounded-lg font-medium/)
  assert.ok(!/text-xs/.test(button), 'every button size uses 14px text')
  assert.match(read('components', 'ui', 'Table.tsx'), /text-xs font-medium uppercase tracking-wide text-muted/)
  // No off-scale text sizes left in the signed-in app.
  const offenders: string[] = []
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true })
    .flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.tsx') ? [path.join(d, e.name)] : [])
  for (const file of [...walk(path.join(ROOT, 'app')), ...walk(path.join(ROOT, 'components'))]) {
    const r = path.relative(ROOT, file).split(path.sep).join('/')
    if (['app/page.tsx', 'app/privacy/page.tsx', 'app/terms/page.tsx'].includes(r)) continue
    if (/text-\[1[1-3]px\]/.test(fs.readFileSync(file, 'utf8'))) offenders.push(r)
  }
  assert.deepEqual(offenders, [])
})

// ── 2 & 4. top bar and headings ─────────────────────────────────────────────

test('the top bar has no Live indicator, carries the page title and an unlabeled brand dropdown', () => {
  const topBar = read('components', 'layout', 'TopBar.tsx')
  assert.ok(!/Live/.test(topBar), 'the Live indicator is still there')
  assert.match(topBar, /<h1/, 'the page title lives in the top bar row')
  assert.ok(!/pageHeader\?\.subtitle/.test(topBar), 'the subtitle beside the page name is still rendered')
  assert.match(read('components', 'ui', 'PageHeader.tsx'), /usePageHeaderSlot/, 'PageHeader registers its title into the top bar')
  assert.match(topBar, /<UserMenu \/>/)
  const selector = read('components', 'brands', 'BrandSelector.tsx')
  assert.ok(!/<label/.test(selector) && !/>\s*Brand\s*</.test(selector), 'the visible "Brand" label is still there')
  assert.match(selector, /aria-label="Brand"/, 'the dropdown still needs an accessible name')
})

test('the signatures tab puts Add Signature in the tabs row with no description line', () => {
  const panel = read('components', 'signatures', 'SignaturesPanel.tsx')
  assert.match(panel, /useTabActions\(addSignatureButton\)/, 'Add Signature lives in the tabs row')
  assert.ok(!/Manage reusable signature banners/.test(panel), 'the signature description line is still there')
})

test('follow-ups is one automated list; manual tasks live on the dashboard', () => {
  const panel = read('components', 'followups', 'FollowUpsPanel.tsx')
  const list = read('components', 'followups', 'AutomatedStepsList.tsx')
  assert.ok(!/My tasks|Automated emails/.test(panel), 'inner tabs are still in Follow-ups')
  assert.ok(!/approved sequences send|They are not tasks/.test(list), 'explanatory lines are still there')
  assert.match(list, /aria-label="Search follow-ups"/)
  const dashboard = read('app', 'dashboard', 'page.tsx')
  assert.match(dashboard, /<MyTasksPanel \/>/)
})

test('primary buttons live in the tabs row; no duplicate empty-state buttons or counts', () => {
  const templates = read('components', 'templates', 'TemplatesPanel.tsx')
  assert.match(templates, /useTabActions\(newTemplateButton\)/, '+ New Template lives in the tabs row')
  assert.ok(!/Create Template|templates`}/.test(templates), 'duplicate template button or count is still there')
  const campaigns = read('components', 'campaigns', 'CampaignsPanel.tsx')
  assert.match(campaigns, /useTabActions\(newCampaignButton\)/, '+ New Campaign lives in the tabs row')
  assert.ok(!/ total`}/.test(campaigns), 'the campaign count line is still there')
  const team = read('components', 'settings', 'TeamPanel.tsx')
  assert.match(team, /useTabActions\(inviteButton\)/, '+ Invite Member lives in the tabs row')
  const batches = read('components', 'batches', 'BatchesPanel.tsx')
  assert.match(batches, /useTabActions\(importButton\)/, 'Batches has an Import Leads action in the tabs row')
  assert.match(batches, /<XlsxImportModal/, 'Batches import opens the real import modal')
  const leads = read('app', 'leads', 'page.tsx')
  assert.ok(!/action=\{\{ label: '\+ New Lead'/.test(leads), 'duplicate New Lead empty-state button is still there')
  const tasks = read('components', 'followups', 'MyTasksPanel.tsx')
  assert.ok(!/\+ New Follow-up/.test(tasks), 'duplicate New Follow-up empty-state button is still there')
})

test('no explanatory empty-state lines; settings explains its disabled fields', () => {
  const files: Array<[string, string]> = [
    ['app', 'leads/page.tsx'], ['app', 'replies/page.tsx'], ['app', 'dashboard/page.tsx'],
    ['components', 'batches/BatchesPanel.tsx'], ['components', 'campaigns/CampaignsPanel.tsx'],
    ['components', 'templates/TemplatesPanel.tsx'], ['components', 'sender-accounts/SenderAccountsPanel.tsx'],
    ['components', 'activity/RecentActivity.tsx'], ['components', 'followups/MyTasksPanel.tsx'],
    ['components', 'followups/AutomatedStepsList.tsx'], ['components', 'emails/EmailHistoryPanel.tsx'],
    ['components', 'replies/UnmatchedRepliesPanel.tsx'], ['components', 'brands/BrandsPanel.tsx'],
    ['components', 'settings/PerformancePanel.tsx'], ['components', 'settings/TeamPanel.tsx'],
  ]
  for (const [dir, file] of files) {
    const source = read(dir, ...file.split('/'))
    assert.ok(!/description=/.test(source), `${file}: an explanatory description line is still there`)
  }
  const replies = read('app', 'replies', 'page.tsx')
  assert.match(replies, /justify-between[^>]*>\s*<div role="tablist" aria-label="Reply views"/, 'Responsible user filter is not in the tabs row')
  const settings = read('components', 'settings', 'WorkspaceSettingsPanel.tsx')
  assert.match(settings, /Loading workspace settings/, 'disabled settings fields have no explanation')
  assert.match(settings, /disabled=\{workspaceLoading\}/, 'settings fields are disabled for a reason other than loading')
})

test('every dashboard page shows its title exactly once, through PageHeader', () => {
  const pages = ['dashboard', 'leads', 'replies', 'outreach', 'resources', 'notifications', 'settings']
  for (const p of pages) {
    const source = read('app', p, 'page.tsx')
    assert.equal((source.match(/<PageHeader\b/g) ?? []).length, 1, `${p}: expected one PageHeader`)
    assert.ok(!/<h1\b/.test(source), `${p}: has its own <h1> as well`)
  }
  // A tab sits under its page's header, so it must not add a frame or a second title.
  const panels = [
    ['batches', 'BatchesPanel.tsx'], ['campaigns', 'CampaignsPanel.tsx'], ['followups', 'FollowUpsPanel.tsx'],
    ['emails', 'EmailHistoryPanel.tsx'], ['templates', 'TemplatesPanel.tsx'], ['sender-accounts', 'SenderAccountsPanel.tsx'],
    ['signatures', 'SignaturesPanel.tsx'], ['brands', 'BrandsPanel.tsx'], ['settings', 'TeamPanel.tsx'],
    ['settings', 'PerformancePanel.tsx'], ['settings', 'WorkspaceSettingsPanel.tsx'], ['activity', 'RecentActivity.tsx'],
  ]
  for (const [dir, file] of panels) {
    const source = read('components', dir, file)
    assert.ok(!/<PageHeader\b|<h1\b|<DashboardLayout\b/.test(source), `${file}: a tab must not render its own page frame or title`)
  }
})

// ── 3. profile photo ────────────────────────────────────────────────────────

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46])
const dataUrl = (type: string, bytes: Buffer) => `data:image/${type};base64,${bytes.toString('base64')}`

test('real PNG and JPEG data URLs are accepted', () => {
  assert.equal(validateAvatarDataUrl(dataUrl('png', PNG)).ok, true)
  assert.equal(validateAvatarDataUrl(dataUrl('jpeg', JPEG)).ok, true)
})

test('anything that is not a small real PNG/JPEG is refused', () => {
  const cases: Array<[string, unknown]> = [
    ['svg (can carry script)', `data:image/svg+xml;base64,${Buffer.from('<svg onload="alert(1)"/>').toString('base64')}`],
    ['gif', dataUrl('gif', Buffer.from('GIF89a'))],
    ['declared png, jpeg bytes', dataUrl('png', JPEG)],
    ['declared jpeg, text bytes', dataUrl('jpeg', Buffer.from('not an image at all'))],
    ['a remote URL', 'https://example.invalid/me.png'],
    ['javascript URL', 'javascript:alert(1)'],
    ['malformed base64', 'data:image/png;base64,@@@@'],
    ['empty', ''],
    ['not a string', 42],
    ['over 2 MB', dataUrl('png', Buffer.concat([PNG, Buffer.alloc(AVATAR_MAX_BYTES)]))],
  ]
  for (const [label, value] of cases) {
    assert.equal(validateAvatarDataUrl(value).ok, false, label)
  }
})

async function avatarSetup(): Promise<Harness> {
  const h = createHarness()
  await h.prisma.workspace.create({ data: { id: 'ws1', name: 'W', timezone: 'UTC', emailProvider: 'auto' } })
  for (const id of ['u1', 'u2']) {
    await h.prisma.user.create({ data: { id, name: id, email: `${id}@example.invalid`, role: 'USER', workspaceId: 'ws1', avatarUrl: null } })
  }
  const authPath = path.resolve(__dirname, '../../lib/auth/withAuth.js')
  require.cache[authPath] = {
    id: authPath, filename: authPath, loaded: true,
    exports: { withAuth: (handler: (r: NextRequest, c: { userId: string; workspaceId: string }) => Promise<Response>) => (r: NextRequest) => handler(r, { userId: 'u1', workspaceId: 'ws1' }) },
  } as NodeJS.Module
  return h
}

test('a user can set, read and remove only their own profile photo', async () => {
  const h = await avatarSetup()
  const route = h.load<typeof import('../../app/api/profile/avatar/route')>('app/api/profile/avatar/route.js')
  const req = (method: string, body?: unknown) => new NextRequest('http://localhost/api/profile/avatar', {
    method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  })
  const photo = dataUrl('png', PNG)

  assert.equal((await route.PUT(req('PUT', { dataUrl: photo }))).status, 200)
  const byId = (id: string) => h.prisma.user.rows.find((u) => u['id'] === id)!
  assert.equal(byId('u1')['avatarUrl'], photo)
  assert.equal(byId('u2')['avatarUrl'], null, 'another user’s record changed')
  assert.equal((await (await route.GET(req('GET'))).json()).data.avatarUrl, photo)

  assert.equal((await route.PUT(req('PUT', { dataUrl: 'data:image/svg+xml;base64,PHN2Zy8+' }))).status, 400)
  assert.equal(byId('u1')['avatarUrl'], photo, 'a rejected upload must not change the stored photo')

  assert.equal((await route.DELETE(req('DELETE'))).status, 200)
  assert.equal(byId('u1')['avatarUrl'], null)
})

test('the avatar shows the photo, offers "Change photo", and checks files before upload', () => {
  const menu = read('components', 'layout', 'UserMenu.tsx')
  assert.match(menu, /avatarUrl\s*\n?\s*(\/\/.*\n\s*)?\? <img src=\{avatarUrl\}/)
  assert.match(menu, /'Change photo'/)
  assert.match(menu, /accept="image\/jpeg,image\/png"/)
  const client = read('lib', 'client', 'profile.ts')
  assert.match(client, /AVATAR_INPUT_MAX_BYTES = 2 \* 1024 \* 1024/)
  assert.match(client, /\['image\/jpeg', 'image\/png'\]\.includes\(file\.type\)/)
  // The photo is served on its own, never with the session check.
  assert.ok(!/avatarUrl/.test(read('app', 'api', 'auth', 'me', 'route.ts')))
  assert.match(read('prisma', 'schema.prisma'), /avatarUrl\s+String\?/)
  assert.ok(exists('prisma', 'migrations', '20260915160000_add_user_avatar_url', 'migration.sql'))
})

// ── 5, 6, 7, 8, 9 ───────────────────────────────────────────────────────────

test('leads rows put "Send email" before the More menu', () => {
  const page = read('app', 'leads', 'page.tsx')
  const actions = page.slice(page.indexOf('actions: ('))
  assert.ok(actions.indexOf('Send email') < actions.indexOf('<ActionMenu'), '"Send email" must come first')
  assert.ok(actions.indexOf('<ActionMenu') < actions.indexOf('Add to batch'), '"Add to batch" lives in the More menu')
})

test('the brands page has no slug field or slug line, and styled Edit/Archive buttons', () => {
  const page = read('components', 'brands', 'BrandsPanel.tsx')
  assert.ok(!/Slug \(optional\)|label="Slug"|\bslug: /.test(page), 'the slug field is still in the form or payload')
  assert.ok(!/brand\.slug/.test(page), 'the slug is still displayed')
  assert.match(page, /<Badge variant="success" label="Active" \/>/)
  assert.match(page, /<Button variant="secondary" size="sm" onClick=\{\(\) => edit\(brand\)\}>Edit<\/Button>/)
  assert.match(page, /<Button variant="warning" size="sm" onClick=\{\(\) => void archive\(brand\)\}>Archive<\/Button>/)
})

test('an empty reconciliation list renders nothing', () => {
  const source = read('components', 'emails', 'UncertainSends.tsx')
  assert.ok(!/All sends resolved/.test(source), 'the resolved line is still rendered')
  assert.match(source, /if \(items\.length === 0 && \(pagination\?\.page \?\? 1\) === 1\) \{\s*return null\s*\}/)
  assert.ok(!/EmptyState/.test(source), 'the large empty state is still used')
  // The explanation box only renders after the empty case has returned.
  assert.ok(source.indexOf('return null') < source.indexOf('How to resolve one'))
})

test('email history is chips, stats and cards with no explanatory lines', () => {
  const panel = read('components', 'emails', 'EmailHistoryPanel.tsx')
  assert.ok(!/All emails sent across your team/.test(panel), 'the subtitle line is still rendered')
  assert.ok(!/TabPanelHeader/.test(panel), 'the panel header row is still used')
  for (const label of ['All', 'Sent', 'Opened', 'Replied', 'Failed']) {
    assert.match(panel, new RegExp(`label: '${label}'`), `the ${label} filter chip is missing`)
  }
  assert.match(panel, /aria-label="Filter email history by member"/)
  assert.match(panel, /placeholder="Search email\.\.\."/)
  assert.match(panel, /stats\[bucketOf\(e\)\] \+= 1/, 'stats are not computed from the loaded emails')
})

// ── 10. unmatched replies tab ───────────────────────────────────────────────

test('unmatched replies live in an admin-only tab of the Replies page', () => {
  const page = read('app', 'replies', 'page.tsx')
  assert.match(page, /\.\.\.\(isAdmin \? \[\{ value: 'unmatched' as Tab, label: 'Unmatched' \}\] : \[\]\)/)
  assert.match(page, /const activeTab: Tab = tab === 'unmatched' && !isAdmin \? 'attention' : tab/)
  assert.match(page, /activeTab === 'unmatched' \? <UnmatchedRepliesPanel \/>/)
  assert.ok(!exists('app', 'admin', 'unmatched-replies', 'page.tsx'), 'the separate admin page still exists')
  assert.ok(!/unmatched-replies/.test(read('components', 'layout', 'Sidebar.tsx')), 'the sidebar still links to it')
  assert.match(read('next.config.js'), /source: '\/admin\/unmatched-replies', destination: '\/replies\?tab=unmatched'/)
  const panel = read('components', 'replies', 'UnmatchedRepliesPanel.tsx')
  assert.match(panel, /Mark all reviewed/)
  assert.match(panel, /Mark reviewed/)
})

async function unmatchedSetup(): Promise<Harness> {
  const h = createHarness()
  for (const ws of ['wsA', 'wsB']) {
    await h.prisma.workspace.create({ data: { id: ws, name: ws, timezone: 'UTC', emailProvider: 'auto' } })
    await h.prisma.brand.create({ data: { id: `brand-${ws}`, workspaceId: ws, name: ws, slug: ws.toLowerCase() } })
  }
  await h.prisma.user.create({ data: { id: 'adminA', name: 'Admin A', email: 'a@example.invalid', role: Role.ADMIN, workspaceId: 'wsA' } })
  await h.prisma.user.create({ data: { id: 'adminB', name: 'Admin B', email: 'b@example.invalid', role: Role.ADMIN, workspaceId: 'wsB' } })
  await h.prisma.user.create({ data: { id: 'memberA', name: 'Member A', email: 'm@example.invalid', role: Role.USER, workspaceId: 'wsA' } })
  const lead = (id: string, ws: string, owner: string, email: string) => h.prisma.lead.create({ data: {
    id, workspaceId: ws, brandId: `brand-${ws}`, ownerId: owner, firstName: 'L', lastName: id, email, normalizedEmail: email, company: 'A',
  } })
  await lead('l1', 'wsA', 'memberA', 'sole@a.invalid')
  await lead('l2', 'wsA', 'memberA', 'shared@x.invalid')
  await lead('l3', 'wsB', 'adminB', 'shared@x.invalid')
  const row = (id: string, from: string, reviewed = false) => h.prisma.unprocessedInboundEmail.create({ data: {
    id, provider: 'resend-inbound', providerInboundId: id, eventId: id, fromEmail: from, toAddresses: [],
    subject: id, bodyText: 'b', bodyHtml: null, reason: 'no-matching-message', rawPayload: {}, receivedAt: new Date(),
    reviewed, reviewedAt: reviewed ? new Date(2020, 0, 1) : null, reviewedById: reviewed ? 'earlier-admin' : null,
  } })
  await row('u-sole-1', 'sole@a.invalid')
  await row('u-sole-2', 'sole@a.invalid')
  await row('u-sole-done', 'sole@a.invalid', true)
  await row('u-shared', 'shared@x.invalid')
  await row('u-stranger', 'stranger@nowhere.invalid')
  return h
}

const forge = (who: string) => {
  const authPath = path.resolve(__dirname, '../../lib/auth/withAuth.js')
  require.cache[authPath] = {
    id: authPath, filename: authPath, loaded: true,
    exports: { withAuth: (handler: (r: NextRequest, c: { userId: string; workspaceId: string }) => Promise<Response>) => (r: NextRequest) => handler(r, { userId: who, workspaceId: 'forged' }) },
  } as NodeJS.Module
}

test('"Mark all reviewed" marks only what the admin can see, and keeps earlier reviewers', async () => {
  const h = await unmatchedSetup()
  forge('adminA')
  const route = h.load<typeof import('../../app/api/admin/unmatched-replies/review-all/route')>('app/api/admin/unmatched-replies/review-all/route.js')
  const res = await route.POST(new NextRequest('http://localhost/api/admin/unmatched-replies/review-all', { method: 'POST' }))
  assert.equal(res.status, 200)
  assert.equal((await res.json()).data.count, 2)

  const byId = (id: string) => h.prisma.unprocessedInboundEmail.rows.find((r) => r['id'] === id)!
  assert.equal(byId('u-sole-1')['reviewed'], true)
  assert.equal(byId('u-sole-1')['reviewedById'], 'adminA')
  assert.equal(byId('u-sole-2')['reviewed'], true)
  assert.equal(byId('u-shared')['reviewed'], false, 'mail from an address two workspaces share must not be touched')
  assert.equal(byId('u-stranger')['reviewed'], false, 'mail from an unknown sender must not be touched')
  assert.equal(byId('u-sole-done')['reviewedById'], 'earlier-admin', 'an earlier reviewer was overwritten')
})

test('another workspace’s admin marks nothing, and a member is refused', async () => {
  const h = await unmatchedSetup()
  forge('adminB')
  let route = h.load<typeof import('../../app/api/admin/unmatched-replies/review-all/route')>('app/api/admin/unmatched-replies/review-all/route.js')
  const res = await route.POST(new NextRequest('http://localhost/x', { method: 'POST' }))
  assert.equal((await res.json()).data.count, 0)
  assert.ok(h.prisma.unprocessedInboundEmail.rows.filter((r) => r['id'] !== 'u-sole-done').every((r) => r['reviewed'] === false))

  forge('memberA')
  delete require.cache[path.resolve(__dirname, '../../app/api/admin/unmatched-replies/review-all/route.js')]
  route = h.load<typeof route>('app/api/admin/unmatched-replies/review-all/route.js')
  assert.equal((await route.POST(new NextRequest('http://localhost/x', { method: 'POST' }))).status, 403)
})
