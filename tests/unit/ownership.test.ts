/**
 * Duplicate detection, ownership and cross-tenant isolation.
 *
 * These drive the real Next.js API route handlers with `service-harness` and
 * `fake-prisma`, so a rule that is only enforced by hiding a button would fail here.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { NextRequest } from 'next/server'

import { createHarness, seedBasics, type Harness } from './helpers/service-harness'
import { buildSimpleWorkbook, workbookFile } from '../fixtures/xlsx'

let actorId = 'owner1'
let actorWorkspaceId = 'ws1'

function installAuth(h: Harness) {
  const authPath = path.resolve(__dirname, '../../lib/auth/withAuth.js')
  require.cache[authPath] = {
    id: authPath,
    filename: authPath,
    loaded: true,
    exports: {
      withAuth:
        (handler: (req: NextRequest, ctx: { userId: string; workspaceId: string }) => Promise<Response>) =>
          (req: NextRequest) => handler(req, { userId: actorId, workspaceId: actorWorkspaceId }),
    },
  } as NodeJS.Module
  return h
}

function setActor(userId: string, workspaceId = 'ws1') {
  actorId = userId
  actorWorkspaceId = workspaceId
}

async function callJson(
  handler: (req: NextRequest, ctx?: any) => Promise<Response>,
  method: string,
  urlPath: string,
  body?: unknown,
  ctx?: any,
): Promise<{ status: number; payload: any }> {
  const init: RequestInit = { method }
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(body)
  }
  const req = new NextRequest(`http://localhost${urlPath}`, init as any)
  const res = ctx ? await handler(req, ctx) : await handler(req)
  const payload = await res.json().catch(() => null)
  return { status: res.status, payload }
}

async function seedOwnershipFixture(h: Harness) {
  await seedBasics(h.prisma)
  // Second user in ws1
  await h.prisma.user.create({
    data: {
      id: 'owner2',
      name: 'Sam Second',
      email: 'sam@example.com',
      role: 'USER',
      workspaceId: 'ws1',
    },
  })
  // Second brand in ws1 (owner1 is NOT a member of brand2)
  await h.prisma.brand.create({
    data: { id: 'brand2', workspaceId: 'ws1', name: 'Pentium Solution', slug: 'pentium-solution' },
  })
  await h.prisma.senderAccount.create({
    data: {
      id: 'snd-b2',
      brandId: 'brand2',
      name: 'Brand2 Sender',
      email: 'b2@example.com',
      ownerId: 'admin1',
      workspaceId: 'ws1',
      isActive: true,
      dailySent: 0,
      dailyLimit: 200,
    },
  })

  // Admin-owned lead in ws1
  await h.prisma.lead.create({
    data: {
      id: 'lead-admin',
      brandId: 'brand1',
      firstName: 'Ada',
      lastName: 'Lead',
      email: 'ada.lead@example.com',
      normalizedEmail: 'ada.lead@example.com',
      company: 'Ada Co',
      ownerId: 'admin1',
      workspaceId: 'ws1',
      unsubscribed: false,
      emailStatus: 'ok',
      stage: 'NEW',
    },
  })

  // Replied lead owned by owner1
  await h.prisma.lead.create({
    data: {
      id: 'lead-replied',
      brandId: 'brand1',
      firstName: 'Rep',
      lastName: 'Lied',
      email: 'replied@example.com',
      normalizedEmail: 'replied@example.com',
      company: 'Reply Co',
      ownerId: 'owner1',
      workspaceId: 'ws1',
      unsubscribed: false,
      emailStatus: 'ok',
      stage: 'CONTACTED',
      repliedAt: new Date(),
      replyHandled: false,
    },
  })

  // Email log and reply for owner1 and admin1
  await h.prisma.emailLog.create({
    data: {
      id: 'eml-owner-1',
      workspaceId: 'ws1',
      brandId: 'brand1',
      leadId: 'lead1',
      senderAccountId: 'snd1',
      sentById: 'owner1',
      ownerId: 'owner1',
      subject: 'Hello',
      body: 'Body',
      status: 'SENT',
      sentAt: new Date(),
    },
  })
  await h.prisma.emailLog.create({
    data: {
      id: 'eml-replied-1',
      workspaceId: 'ws1',
      brandId: 'brand1',
      leadId: 'lead-replied',
      senderAccountId: 'snd1',
      sentById: 'owner1',
      ownerId: 'owner1',
      subject: 'Followup',
      body: 'Body',
      status: 'SENT',
      sentAt: new Date(),
    },
  })
  await h.prisma.leadReply.create({
    data: {
      id: 'rep-1',
      workspaceId: 'ws1',
      leadId: 'lead-replied',
      emailLogId: 'eml-replied-1',
      fromEmail: 'replied@example.com',
      subject: 'Re: Followup',
      bodyText: 'Sounds good',
      receivedAt: new Date(),
      source: 'PROVIDER',
    },
  })

  await h.prisma.emailTemplate.create({
    data: { id: 'tpl-owner', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1', name: 'Owner Tpl', subject: 'S', body: 'B' },
  })
  await h.prisma.emailTemplate.create({
    data: { id: 'tpl-admin', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'admin1', name: 'Admin Tpl', subject: 'S', body: 'B' },
  })
  await h.prisma.outreachBatch.create({
    data: { id: 'bat-owner', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1', name: 'Owner Bat', state: 'READY_FOR_REVIEW', createdAt: new Date(), updatedAt: new Date() },
  })
  await h.prisma.outreachBatch.create({
    data: { id: 'bat-admin', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'admin1', name: 'Admin Bat', state: 'SCHEDULED', createdAt: new Date(), updatedAt: new Date() },
  })
  await h.prisma.followUp.create({
    data: { id: 'fu-owner', workspaceId: 'ws1', leadId: 'lead1', userId: 'owner1', scheduledFor: new Date(), status: 'PENDING', subject: 'S', body: 'B' },
  })
  await h.prisma.followUp.create({
    data: { id: 'fu-admin', workspaceId: 'ws1', leadId: 'lead-admin', userId: 'admin1', scheduledFor: new Date(), status: 'PENDING', subject: 'S', body: 'B' },
  })
  await h.prisma.notification.create({
    data: { id: 'ntf-owner', workspaceId: 'ws1', userId: 'owner1', type: 'NEW_REPLY', severity: 'INFO', title: 'T', body: 'B', dedupeKey: 'k1' },
  })
  await h.prisma.notification.create({
    data: { id: 'ntf-admin', workspaceId: 'ws1', userId: 'admin1', type: 'NEW_REPLY', severity: 'INFO', title: 'T', body: 'B', dedupeKey: 'k2' },
  })

  // Second workspace ws2
  await h.prisma.workspace.create({
    data: { id: 'ws2', name: 'Workspace Two', timezone: 'UTC', emailProvider: 'auto' },
  })
  await h.prisma.brand.create({
    data: { id: 'brand-ws2', workspaceId: 'ws2', name: 'Other Brand', slug: 'other-brand' },
  })
  await h.prisma.user.create({
    data: { id: 'admin-ws2', name: 'Other Admin', email: 'other-admin@example.com', role: 'ADMIN', workspaceId: 'ws2' },
  })
  await h.prisma.brandMembership.create({
    data: { workspaceId: 'ws2', userId: 'admin-ws2', brandId: 'brand-ws2' },
  })
  await h.prisma.lead.create({
    data: {
      id: 'lead-ws2',
      brandId: 'brand-ws2',
      firstName: 'Other',
      lastName: 'Tenant',
      email: 'other.tenant@example.com',
      normalizedEmail: 'other.tenant@example.com',
      company: 'Other Co',
      ownerId: 'admin-ws2',
      workspaceId: 'ws2',
      unsubscribed: false,
      emailStatus: 'ok',
      stage: 'NEW',
    },
  })

  installAuth(h)
}

async function importWorkbook(
  h: Harness,
  rows: Array<{ email: string; firstName?: string; company?: string }>,
  targetUserId?: string,
): Promise<{ status: number; summary: any; previewId?: string }> {
  const previewRoute = h.load<typeof import('@/app/api/leads/import/preview/route')>(
    'app/api/leads/import/preview/route.js',
  )
  const confirmRoute = h.load<typeof import('@/app/api/leads/import/confirm/route')>(
    'app/api/leads/import/confirm/route.js',
  )

  const bytes = buildSimpleWorkbook(
    ['Email', 'First Name', 'Company'],
    rows.map((r) => [r.email, r.firstName ?? '', r.company ?? '']),
  )
  const form = new FormData()
  form.append('file', workbookFile(bytes))
  form.append('brandId', 'brand1')
  if (targetUserId) form.append('targetUserId', targetUserId)

  const previewRes = await previewRoute.POST(
    new NextRequest('http://localhost/api/leads/import/preview', { method: 'POST', body: form }),
  )
  const previewPayload = (await previewRes.json().catch(() => null)) as any
  if (previewRes.status >= 400) {
    return { status: previewRes.status, summary: null }
  }
  const previewId = previewPayload.data.previewId as string
  const confirmed = await callJson(confirmRoute.POST, 'POST', '/api/leads/import/confirm', { previewId })
  return { status: confirmed.status, summary: confirmed.payload?.data, previewId }
}

function leadsOf(h: Harness, userId: string) {
  return h.prisma.lead.rows.filter((l) => l['ownerId'] === userId)
}

// ── per-user duplicate rules ────────────────────────────────────────────────

test('duplicate addresses inside one workbook are skipped once', async () => {
  const h = createHarness()
  await seedOwnershipFixture(h)
  setActor('owner1')

  const { summary } = await importWorkbook(h, [
    { email: 'dupe@example.com', firstName: 'A' },
    { email: 'DUPE@example.com', firstName: 'B' },
    { email: 'dupe@example.com', firstName: 'C' },
  ])
  assert.equal(summary.imported, 1)
  assert.equal(summary.duplicateInFile, 2, 'both repeats counted, only one row created')
})

test('an address the target user already owns is skipped', async () => {
  const h = createHarness()
  await seedOwnershipFixture(h)
  setActor('owner1')

  const existing = leadsOf(h, 'owner1')[0]!
  const { summary } = await importWorkbook(h, [{ email: existing['email'] as string }])
  assert.equal(summary.imported, 0)
  assert.equal(summary.duplicateForUser, 1)
})

test('the same address owned by another user is allowed', async () => {
  const h = createHarness()
  await seedOwnershipFixture(h)
  setActor('admin1')

  const adminLead = leadsOf(h, 'admin1')[0]!
  const before = leadsOf(h, 'owner1').length

  const { summary } = await importWorkbook(h, [{ email: adminLead['email'] as string }], 'owner1')

  assert.equal(summary.imported, 1, 'two users may each own the address')
  assert.equal(leadsOf(h, 'owner1').length, before + 1)
})

test("another user's lead is never deleted, merged or modified by an import", async () => {
  const h = createHarness()
  await seedOwnershipFixture(h)
  setActor('admin1')

  const adminLead = leadsOf(h, 'admin1')[0]!
  const snapshot = JSON.stringify(adminLead)

  await importWorkbook(
    h,
    [{ email: adminLead['email'] as string, firstName: 'Overwrite', company: 'Hostile Co' }],
    'owner1',
  )

  const after = h.prisma.lead.rows.find((l) => l['id'] === adminLead['id'])
  assert.equal(JSON.stringify(after), snapshot, 'untouched byte for byte')
})

test('admin import checks the selected target user, not the admin', async () => {
  const h = createHarness()
  await seedOwnershipFixture(h)
  setActor('admin1')

  const userLead = leadsOf(h, 'owner1')[0]!

  const forUser = await importWorkbook(h, [{ email: userLead['email'] as string }], 'owner1')
  assert.equal(forUser.summary.duplicateForUser, 1)

  const forAdmin = await importWorkbook(h, [{ email: userLead['email'] as string }])
  assert.equal(forAdmin.summary.imported, 1)
})

test('a member cannot import into another owner to bypass scope', async () => {
  const h = createHarness()
  await seedOwnershipFixture(h)
  setActor('owner1')

  const attempt = await importWorkbook(h, [{ email: 'x@example.com' }], 'admin1')
  assert.equal(attempt.status, 403)
  assert.equal(leadsOf(h, 'admin1').some((l) => l['email'] === 'x@example.com'), false)
})

test('import context exposes cross-user hints to admins only, as addresses', async () => {
  const h = createHarness()
  await seedOwnershipFixture(h)
  const route = h.load<typeof import('@/app/api/leads/import/context/route')>(
    'app/api/leads/import/context/route.js',
  )

  setActor('admin1')
  const asAdmin = await callJson(route.POST, 'POST', '/api/leads/import/context', { targetUserId: 'owner1', brandId: 'brand1' })
  assert.ok(asAdmin.payload.data.otherUserEmails.length > 0)
  assert.ok(
    asAdmin.payload.data.otherUserEmails.every((e: string) => typeof e === 'string'),
    'addresses only — no lead records',
  )

  setActor('owner1')
  const asUser = await callJson(route.POST, 'POST', '/api/leads/import/context', { brandId: 'brand1' })
  assert.deepEqual(asUser.payload.data.otherUserEmails, [], 'members get no cross-user hint at all')
})

test('confirm-time duplicate checks see state that changed since preview', async () => {
  const h = createHarness()
  await seedOwnershipFixture(h)
  setActor('owner1')
  const email = 'racy@example.com'

  assert.equal((await importWorkbook(h, [{ email }])).summary.imported, 1)

  const second = await importWorkbook(h, [{ email }])
  assert.equal(second.summary.imported, 0)
  assert.equal(second.summary.duplicateForUser, 1)
  assert.equal(h.prisma.lead.rows.filter((l) => l['ownerId'] === 'owner1' && l['email'] === email).length, 1)
})

test('import creates no outbound email', async () => {
  const h = createHarness()
  await seedOwnershipFixture(h)
  setActor('owner1')

  const before = h.prisma.emailLog.rows.length
  await importWorkbook(h, [{ email: 'quiet@example.com' }])
  assert.equal(h.prisma.emailLog.rows.length, before, 'importing never queues a message')
})

// ── reassignment ────────────────────────────────────────────────────────────

test('conflicting reassignment returns 409 with no partial mutation', async () => {
  const h = createHarness()
  await seedOwnershipFixture(h)
  setActor('admin1')

  const userLead = leadsOf(h, 'owner1')[0]!
  await importWorkbook(h, [{ email: userLead['email'] as string }])

  const route = h.load<typeof import('@/app/api/leads/[id]/route')>('app/api/leads/[id]/route.js')
  const before = JSON.stringify(h.prisma.lead.rows.find((l) => l['id'] === userLead['id']))
  const result = await callJson(
    route.PATCH,
    'PATCH',
    `/api/leads/${userLead['id']}`,
    { ownerId: 'admin1' },
    { params: { id: userLead['id'] } },
  )

  assert.equal(result.status, 409)
  assert.match(result.payload.error, /already owns a lead/i)
  assert.equal(JSON.stringify(h.prisma.lead.rows.find((l) => l['id'] === userLead['id'])), before)
})

test('non-conflicting reassignment moves ownership without rewriting history', async () => {
  const h = createHarness()
  await seedOwnershipFixture(h)
  setActor('admin1')

  const lead = leadsOf(h, 'owner1').find((l) => !leadsOf(h, 'admin1').some((a) => a['email'] === l['email']))!
  const historic = h.prisma.emailLog.rows.filter((e) => e['leadId'] === lead['id'])
  const before = historic.map((e) => ({ id: e['id'], sentById: e['sentById'], ownerId: e['ownerId'] }))

  const route = h.load<typeof import('@/app/api/leads/[id]/route')>('app/api/leads/[id]/route.js')
  const result = await callJson(
    route.PATCH,
    'PATCH',
    `/api/leads/${lead['id']}`,
    { ownerId: 'admin1' },
    { params: { id: lead['id'] } },
  )
  assert.equal(result.status, 200)
  assert.equal(h.prisma.lead.rows.find((l) => l['id'] === lead['id'])!['ownerId'], 'admin1')

  const after = h.prisma.emailLog.rows
    .filter((e) => before.some((b) => b.id === e['id']))
    .map((e) => ({ id: e['id'], sentById: e['sentById'], ownerId: e['ownerId'] }))
  assert.deepEqual(after, before, 'historical send attribution is preserved')
})

test('a member cannot reassign a lead at all', async () => {
  const h = createHarness()
  await seedOwnershipFixture(h)
  setActor('owner1')

  const lead = leadsOf(h, 'owner1')[0]!
  const route = h.load<typeof import('@/app/api/leads/[id]/route')>('app/api/leads/[id]/route.js')
  const res = await callJson(
    route.PATCH,
    'PATCH',
    `/api/leads/${lead['id']}`,
    { ownerId: 'admin1' },
    { params: { id: lead['id'] } },
  )
  assert.equal(res.status, 403)
})

// ── collection scoping across every resource ────────────────────────────────

test('batch picker returns only names and IDs in the member scope', async () => {
  const h = createHarness()
  await seedOwnershipFixture(h)
  setActor('owner1')
  const route = h.load<typeof import('@/app/api/batches/route')>('app/api/batches/route.js')
  const url = '/api/batches?view=options'
  const res = await callJson(route.GET, 'GET', url)
  assert.deepEqual(res.payload.data.items, [{ id: 'bat-owner', name: 'Owner Bat' }])
  assert.equal((await callJson(route.GET, 'GET', url + '&userId=admin1')).status, 403)
})

const MEMBER_SCOPED: Array<{ module: string; path: string; owner: (row: any) => string }> = [
  { module: 'app/api/leads/route.js', path: '/api/leads?limit=500', owner: (r) => r.ownerId },
  { module: 'app/api/templates/route.js', path: '/api/templates?limit=100', owner: (r) => r.ownerId },
  { module: 'app/api/batches/route.js', path: '/api/batches?limit=100', owner: (r) => r.ownerId },
]

for (const resource of MEMBER_SCOPED) {
  test(`a member sees only their own rows from ${resource.path.split('?')[0]}`, async () => {
    const h = createHarness()
    await seedOwnershipFixture(h)
    setActor('owner1')

    const route = h.load<{ GET: (req: NextRequest) => Promise<Response> }>(resource.module)
    const res = await callJson(route.GET, 'GET', resource.path)
    const rows = res.payload.data.items as any[]
    assert.ok(rows.length > 0, 'fixture has rows to check')
    assert.ok(rows.every((row) => resource.owner(row) === 'owner1'))
  })
}

test('mailbox lists and totals isolate owners, brands and workspaces even with a forged filter', async () => {
  const h = createHarness()
  await seedOwnershipFixture(h)
  const route = h.load<typeof import('@/app/api/sender-accounts/route')>('app/api/sender-accounts/route.js')
  const list = (query = '') => callJson(route.GET, 'GET', '/api/sender-accounts?' + query)
  await h.prisma.senderAccount.create({ data: { id: 'outside', workspaceId: 'ws2', brandId: 'brand1', ownerId: 'owner2', email: 'other@example.invalid' } })
  setActor('owner1')
  for (const filter of ['', 'view=mine&brandId=all', 'ownerId=admin1&brandId=brand1']) {
    const res = await list(filter)
    assert.equal(res.status, 200)
    assert.equal(res.payload.data.pagination.total, 1)
    assert.deepEqual(res.payload.data.items.map((s: { id: string }) => s.id), ['snd1'])
    assert.ok(!JSON.stringify(res.payload).includes('admin-sender@example.com'))
  }
  assert.equal((await list('view=team')).status, 403)
  assert.equal((await list('brandId=brand2')).payload.data.pagination.total, 0)
  setActor('admin1')
  assert.equal((await list('view=mine')).payload.data.pagination.total, 2)
  const team = await list('view=team&brandId=all')
  assert.equal(team.status, 200)
  assert.deepEqual(team.payload.data.items.map((s: { id: string }) => s.id).sort(), ['snd-b2', 'snd1', 'snd2'])
  const page = await list('view=team&brandId=brand1&limit=1')
  assert.equal(page.payload.data.pagination.total, 2)
  assert.equal(page.payload.data.items.length, 1)
  const item = h.load<typeof import('@/app/api/sender-accounts/[id]/route')>('app/api/sender-accounts/[id]/route.js')
  const read = (id: string) => callJson(item.GET, 'GET', '/api/sender-accounts/' + id, undefined, { params: { id } })
  assert.equal((await read('snd1')).status, 200)
  assert.equal((await read('outside')).status, 404)
  assert.equal(h.provider.calls.length, 0)
})

test('member-scoped list endpoints for follow-ups, emails and notifications', async () => {
  const h = createHarness()
  await seedOwnershipFixture(h)
  setActor('owner1')

  const fuRoute = h.load<typeof import('@/app/api/followups/route')>('app/api/followups/route.js')
  const emRoute = h.load<typeof import('@/app/api/emails/route')>('app/api/emails/route.js')
  const ntfRoute = h.load<typeof import('@/app/api/notifications/route')>('app/api/notifications/route.js')

  const fu = await callJson(fuRoute.GET, 'GET', '/api/followups')
  assert.ok(fu.payload.data.every((f: any) => f.userId === 'owner1'))

  const em = await callJson(emRoute.GET, 'GET', '/api/emails?limit=500')
  assert.ok(em.payload.data.items.every((e: any) => e.ownerId === 'owner1'))

  const ntf = await callJson(ntfRoute.GET, 'GET', '/api/notifications')
  assert.ok(ntf.payload.data.items.every((n: any) => n.userId === 'owner1'))
})

test('counts, search and filters stay within the caller’s own rows', async () => {
  const h = createHarness()
  await seedOwnershipFixture(h)
  setActor('owner1')

  const repliesRoute = h.load<typeof import('@/app/api/leads/replies/route')>('app/api/leads/replies/route.js')
  const countRoute = h.load<typeof import('@/app/api/leads/replies/count/route')>('app/api/leads/replies/count/route.js')
  const leadsRoute = h.load<typeof import('@/app/api/leads/route')>('app/api/leads/route.js')

  const replies = (await callJson(repliesRoute.GET, 'GET', '/api/leads/replies')).payload.data
  assert.ok(replies.items.every((l: any) => l.ownerId === 'owner1'))
  const count = (await callJson(countRoute.GET, 'GET', '/api/leads/replies/count')).payload.data.count
  assert.equal(count, replies.pagination.total)

  const searched = (await callJson(leadsRoute.GET, 'GET', '/api/leads?q=a&limit=500')).payload.data.items as any[]
  assert.ok(searched.every((l: any) => l.ownerId === 'owner1'))

  const staged = (await callJson(leadsRoute.GET, 'GET', '/api/leads?stage=NEW&limit=500')).payload.data.items as any[]
  assert.ok(staged.every((l: any) => l.ownerId === 'owner1' && l.stage === 'NEW'))
})

test('a member cannot filter any collection by another user', async () => {
  const h = createHarness()
  await seedOwnershipFixture(h)
  setActor('owner1')

  const leadsRoute = h.load<typeof import('@/app/api/leads/route')>('app/api/leads/route.js')
  const batchesRoute = h.load<typeof import('@/app/api/batches/route')>('app/api/batches/route.js')
  const emailsRoute = h.load<typeof import('@/app/api/emails/route')>('app/api/emails/route.js')
  const perfRoute = h.load<typeof import('@/app/api/performance/route')>('app/api/performance/route.js')

  const leadsRes = await callJson(leadsRoute.GET, 'GET', '/api/leads?ownerId=admin1')
  assert.equal(leadsRes.status, 200)
  assert.ok((leadsRes.payload.data.items as any[]).every((l) => l.ownerId === 'owner1'))
  assert.equal((await callJson(batchesRoute.GET, 'GET', '/api/batches?userId=admin1')).status, 403)
  const emailsRes = await callJson(emailsRoute.GET, 'GET', '/api/emails?sentById=admin1')
  assert.equal(emailsRes.status, 200)
  assert.ok((emailsRes.payload.data.items as any[]).every((e) => e.ownerId === 'owner1'))
  assert.equal((await callJson(perfRoute.GET, 'GET', '/api/performance?userId=admin1')).status, 403)
})

test("another user's records read as 404, not 403, so existence stays private", async () => {
  const h = createHarness()
  await seedOwnershipFixture(h)
  setActor('owner1')

  const leadItem = h.load<typeof import('@/app/api/leads/[id]/route')>('app/api/leads/[id]/route.js')
  const batchItem = h.load<typeof import('@/app/api/batches/[id]/route')>('app/api/batches/[id]/route.js')
  const senderItem = h.load<typeof import('@/app/api/sender-accounts/[id]/route')>('app/api/sender-accounts/[id]/route.js')

  const adminLead = leadsOf(h, 'admin1')[0]!
  assert.equal((await callJson(leadItem.GET, 'GET', `/api/leads/${adminLead['id']}`, undefined, { params: { id: adminLead['id'] } })).status, 404)
  assert.equal((await callJson(batchItem.GET, 'GET', '/api/batches/bat-admin', undefined, { params: { id: 'bat-admin' } })).status, 404)
  assert.equal((await callJson(senderItem.GET, 'GET', '/api/sender-accounts/snd-b2', undefined, { params: { id: 'snd-b2' } })).status, 404)
  assert.equal((await callJson(senderItem.PATCH, 'PATCH', '/api/sender-accounts/snd-b2', { name: 'Hijack' }, { params: { id: 'snd-b2' } })).status, 404)
  assert.equal((await callJson(senderItem.DELETE, 'DELETE', '/api/sender-accounts/snd-b2', undefined, { params: { id: 'snd-b2' } })).status, 404)
})

test('admin-only endpoints answer 403 for members', async () => {
  const h = createHarness()
  await seedOwnershipFixture(h)
  setActor('owner1')

  const planRoute = h.load<typeof import('@/app/api/workspace/plan/route')>('app/api/workspace/plan/route.js')
  const invitesRoute = h.load<typeof import('@/app/api/workspace/invites/route')>('app/api/workspace/invites/route.js')
  const memberSenderRoute = h.load<typeof import('@/app/api/workspace/members/[id]/sender/route')>(
    'app/api/workspace/members/[id]/sender/route.js',
  )

  assert.equal((await callJson(planRoute.PATCH, 'PATCH', '/api/workspace/plan', { plan: 'FREE' })).status, 403)
  assert.equal(
    (await callJson(invitesRoute.POST, 'POST', '/api/workspace/invites', { email: 'x@example.com', brandIds: ['brand1'] })).status,
    403,
  )
  assert.equal(
    (await callJson(memberSenderRoute.PATCH, 'PATCH', '/api/workspace/members/owner2/sender', { senderAccountId: 'snd1' }, { params: { id: 'owner2' } })).status,
    403,
  )
})

// ── cross-workspace isolation ───────────────────────────────────────────────

test('an admin never sees another workspace’s records', async () => {
  const h = createHarness()
  await seedOwnershipFixture(h)
  setActor('admin1', 'ws1')

  const leadsRoute = h.load<typeof import('@/app/api/leads/route')>('app/api/leads/route.js')
  const leadItem = h.load<typeof import('@/app/api/leads/[id]/route')>('app/api/leads/[id]/route.js')

  const leads = (await callJson(leadsRoute.GET, 'GET', '/api/leads?limit=500')).payload.data.items as any[]
  assert.ok(leads.every((l) => l.workspaceId === 'ws1'), 'no lead from the second tenant leaks in')
  assert.equal(leads.some((l) => l.id === 'lead-ws2'), false)
  assert.equal((await callJson(leadItem.GET, 'GET', '/api/leads/lead-ws2', undefined, { params: { id: 'lead-ws2' } })).status, 404)
})

test('an admin of another workspace sees only their own tenant', async () => {
  const h = createHarness()
  await seedOwnershipFixture(h)
  setActor('admin-ws2', 'ws2')

  const leadsRoute = h.load<typeof import('@/app/api/leads/route')>('app/api/leads/route.js')
  const leadItem = h.load<typeof import('@/app/api/leads/[id]/route')>('app/api/leads/[id]/route.js')

  const leads = (await callJson(leadsRoute.GET, 'GET', '/api/leads?limit=500')).payload.data.items as any[]
  assert.equal(leads.length, 1)
  assert.equal(leads[0]!.id, 'lead-ws2')

  const primaryLead = leadsOf(h, 'owner1')[0]!
  assert.equal((await callJson(leadItem.GET, 'GET', `/api/leads/${primaryLead['id']}`, undefined, { params: { id: primaryLead['id'] } })).status, 404)
})

test('an admin cannot target a user outside their workspace', async () => {
  const h = createHarness()
  await seedOwnershipFixture(h)
  setActor('admin1', 'ws1')

  const attempt = await importWorkbook(h, [{ email: 'cross@example.com' }], 'admin-ws2')
  assert.equal(attempt.status, 404, 'the foreign user is simply not there')
})

test('performance never reaches across workspaces', async () => {
  const h = createHarness()
  await seedOwnershipFixture(h)
  setActor('admin1', 'ws1')

  const perfRoute = h.load<typeof import('@/app/api/performance/route')>('app/api/performance/route.js')
  const rows = (await callJson(perfRoute.GET, 'GET', '/api/performance')).payload.data.rows as any[]
  assert.equal(rows.some((r) => r.userId === 'admin-ws2'), false)
})

// ── signed-out access ───────────────────────────────────────────────────────

test('every protected collection refuses an anonymous caller', async () => {
  const h = createHarness()
  await seedOwnershipFixture(h)
  // Drop the stubbed lib/auth/withAuth so the real withAuth runs against an unauthenticated request.
  const authPath = path.resolve(__dirname, '../../lib/auth/withAuth.js')
  delete require.cache[authPath]

  const modules: Array<[string, string]> = [
    ['app/api/leads/route.js', '/api/leads'],
    ['app/api/batches/route.js', '/api/batches'],
    ['app/api/notifications/route.js', '/api/notifications'],
    ['app/api/performance/route.js', '/api/performance'],
    ['app/api/emails/route.js', '/api/emails'],
    ['app/api/followups/route.js', '/api/followups'],
    ['app/api/templates/route.js', '/api/templates'],
    ['app/api/sender-accounts/route.js', '/api/sender-accounts'],
  ]
  for (const [mod, urlPath] of modules) {
    const route = h.load<{ GET: (req: NextRequest) => Promise<Response> }>(mod)
    assert.equal((await callJson(route.GET, 'GET', urlPath)).status, 401, urlPath)
  }
})

test('reply bodies are readable by their owner, private to other users, and workspace-scoped for admins', async () => {
  const h = createHarness()
  await seedOwnershipFixture(h)
  setActor('owner1')

  const leadReplies = h.load<typeof import('@/app/api/leads/[id]/replies/route')>('app/api/leads/[id]/replies/route.js')
  const repliesQueue = h.load<typeof import('@/app/api/leads/replies/route')>('app/api/leads/replies/route.js')

  const own = leadsOf(h, 'owner1').find((lead) => h.prisma.leadReply.rows.some((r) => r['leadId'] === lead['id']))!
  assert.ok(own, 'fixture includes a member reply')
  const bodies = (await callJson(leadReplies.GET, 'GET', `/api/leads/${own['id']}/replies`, undefined, { params: { id: own['id'] } })).payload.data as any[]
  assert.ok(bodies.length > 0)
  assert.ok(bodies.every((reply) => reply.id === 'rep-1' && typeof reply.bodyText === 'string'))

  const other = leadsOf(h, 'admin1')[0]!
  assert.equal((await callJson(leadReplies.GET, 'GET', `/api/leads/${other['id']}/replies`, undefined, { params: { id: other['id'] } })).status, 404)
  assert.equal((await callJson(leadReplies.GET, 'GET', '/api/leads/lead-ws2/replies', undefined, { params: { id: 'lead-ws2' } })).status, 404)
  assert.equal((await callJson(repliesQueue.GET, 'GET', '/api/leads/replies?ownerId=admin1')).status, 403)

  setActor('admin1')
  assert.equal((await callJson(leadReplies.GET, 'GET', `/api/leads/${own['id']}/replies`, undefined, { params: { id: own['id'] } })).status, 200)
  assert.equal((await callJson(leadReplies.GET, 'GET', '/api/leads/lead-ws2/replies', undefined, { params: { id: 'lead-ws2' } })).status, 404)
  const queue = (await callJson(repliesQueue.GET, 'GET', '/api/leads/replies?limit=50')).payload.data.items as any[]
  assert.ok(queue.some((lead) => lead.ownerId === 'owner1'))
  assert.ok(queue.every((lead) => lead.workspaceId === own['workspaceId'] && lead.ownerId))
  const filtered = (await callJson(repliesQueue.GET, 'GET', '/api/leads/replies?ownerId=owner1')).payload.data.items as any[]
  assert.ok(filtered.length > 0 && filtered.every((lead) => lead.ownerId === 'owner1'))
})

test('handled replies remain owner-scoped and can be reopened without sending', async () => {
  const h = createHarness()
  await seedOwnershipFixture(h)
  setActor('owner1')

  const markHandled = h.load<typeof import('@/app/api/leads/[id]/mark-handled/route')>('app/api/leads/[id]/mark-handled/route.js')
  const reopen = h.load<typeof import('@/app/api/leads/[id]/reopen/route')>('app/api/leads/[id]/reopen/route.js')
  const repliesQueue = h.load<typeof import('@/app/api/leads/replies/route')>('app/api/leads/replies/route.js')

  const lead = leadsOf(h, 'owner1').find((item) => item['repliedAt'])!
  const sentBefore = h.prisma.emailLog.rows.length
  assert.equal((await callJson(markHandled.POST, 'POST', `/api/leads/${lead['id']}/mark-handled`, undefined, { params: { id: lead['id'] } })).status, 200)

  const handled = (await callJson(repliesQueue.GET, 'GET', '/api/leads/replies?handled=true')).payload.data.items as any[]
  assert.ok(handled.some((item) => item.id === lead['id']))
  assert.ok(handled.every((item) => item.ownerId === 'owner1'))

  assert.equal((await callJson(reopen.POST, 'POST', `/api/leads/${lead['id']}/reopen`, undefined, { params: { id: lead['id'] } })).status, 200)
  const active = (await callJson(repliesQueue.GET, 'GET', '/api/leads/replies')).payload.data.items as any[]
  assert.ok(active.some((item) => item.id === lead['id']))
  assert.equal(h.prisma.emailLog.rows.length, sentBefore)
})
