/**
 * What a member may author, and what they may not reach.
 *
 * Templates and sender accounts used to be admin-only on the server: both POST
 * routes called `requireWorkspaceAdmin`, and both `[id]` routes refused any
 * actor whose role was not ADMIN. Opening those up is only safe if the checks
 * that remain are the ones actually doing the work — brand assignment and
 * record ownership — so these tests drive the **real route modules** and assert
 * the refusals directly. A rule enforced only by hiding a button would pass a
 * UI test and fail every one of these.
 *
 * The cases that matter, for each of the two resources:
 *
 *   - a member creates in a brand they are assigned to            → 201, owned by them
 *   - a member creates in a brand they are not assigned to        → 404 (never 403)
 *   - a member creates in an archived brand                       → 403, named
 *   - a member edits or deletes a colleague's record              → 404
 *   - a member edits or deletes their own                         → 200
 *   - an admin reaches any record in their own workspace          → 200
 *   - nobody reaches another workspace                            → 404
 *
 * 404 rather than 403 for "not yours" is deliberate and is asserted, not
 * incidental: the difference between the two statuses is itself a disclosure —
 * it confirms that a colleague's record exists.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { NextRequest } from 'next/server'

import { createHarness, seedBasics, type Harness } from './helpers/service-harness'

type TemplatesRoute = typeof import('../../app/api/templates/route')
type TemplateItemRoute = typeof import('../../app/api/templates/[id]/route')
type SendersRoute = typeof import('../../app/api/sender-accounts/route')
type SenderItemRoute = typeof import('../../app/api/sender-accounts/[id]/route')

/** Who the forged `withAuth` reports on the next call. */
let actorId = 'owner1'

function installAuth() {
  const authPath = path.resolve(__dirname, '../../lib/auth/withAuth.js')
  require.cache[authPath] = {
    id: authPath,
    filename: authPath,
    loaded: true,
    exports: {
      withAuth:
        (handler: (req: NextRequest, ctx: { userId: string; workspaceId: string }) => Promise<Response>) =>
          (req: NextRequest) =>
            // `workspaceId` is deliberately a forged value the routes must ignore:
            // they are expected to re-derive the real one from the user record.
            handler(req, { userId: actorId, workspaceId: 'forged' }),
    },
  } as NodeJS.Module
}

async function setup(): Promise<Harness> {
  const h = createHarness()
  await seedBasics(h.prisma)
  // A second brand in the same workspace that owner1 is NOT assigned to.
  await h.prisma.brand.create({ data: { id: 'brand2', workspaceId: 'ws1', name: 'Pentium Solution', slug: 'pentium-solution' } })
  // An archived brand owner1 *is* assigned to: assignment alone must not admit writes.
  await h.prisma.brand.create({ data: { id: 'brandArchived', workspaceId: 'ws1', name: 'Retired Line', slug: 'retired-line', status: 'ARCHIVED' } })
  await h.prisma.brandMembership.create({ data: { workspaceId: 'ws1', userId: 'owner1', brandId: 'brandArchived' } })
  // A separate tenant, to prove nothing crosses it.
  await h.prisma.workspace.create({ data: { id: 'ws2', name: 'Other Tenant', timezone: 'UTC', emailProvider: 'auto' } })
  await h.prisma.brand.create({ data: { id: 'brandOther', workspaceId: 'ws2', name: 'Outsider', slug: 'outsider' } })
  installAuth()
  return h
}

const post = (url: string, body: unknown) =>
  new NextRequest(url, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
const patch = (url: string, body: unknown) =>
  new NextRequest(url, { method: 'PATCH', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
const del = (url: string) => new NextRequest(url, { method: 'DELETE' })

const templateBody = (brandId: string, name = 'Probe') => ({
  brandId, name, subject: 'Subject line', body: 'Hello {firstName}, a short note.',
})
const senderBody = (brandId: string, email = 'probe@example.invalid') => ({
  brandId, email, name: 'Probe Sender',
})

// ── templates ───────────────────────────────────────────────────────────────

test('a member creates a template in an assigned brand, owned by themselves', async () => {
  const h = await setup()
  const route = h.load<TemplatesRoute>('app/api/templates/route.js')
  actorId = 'owner1'

  const res = await route.POST(post('http://localhost/api/templates', templateBody('brand1')))
  assert.equal(res.status, 201, 'a member must be able to write their own copy')

  const created = (await res.json()).data
  assert.equal(created.ownerId, 'owner1', 'the row must be stamped with the actor, not the request')
  assert.equal(created.brandId, 'brand1')
  assert.equal(created.workspaceId, 'ws1', 'the forged workspace in the token must be ignored')
})

test('a member cannot create a template in a brand they are not assigned to', async () => {
  const h = await setup()
  const route = h.load<TemplatesRoute>('app/api/templates/route.js')
  actorId = 'owner1'

  const res = await route.POST(post('http://localhost/api/templates', templateBody('brand2')))
  // 404, not 403: an unassigned brand must be indistinguishable from one that
  // does not exist, or the response enumerates the workspace.
  assert.equal(res.status, 404)
  assert.equal(h.prisma.emailTemplate.rows.length, 0, 'a refused create still wrote a row')
})

test('a member cannot create a template in another workspace’s brand', async () => {
  const h = await setup()
  const route = h.load<TemplatesRoute>('app/api/templates/route.js')
  actorId = 'owner1'

  const res = await route.POST(post('http://localhost/api/templates', templateBody('brandOther')))
  assert.equal(res.status, 404)
  assert.equal(h.prisma.emailTemplate.rows.length, 0)
})

test('an archived brand refuses new templates even from an assigned member', async () => {
  const h = await setup()
  const route = h.load<TemplatesRoute>('app/api/templates/route.js')
  actorId = 'owner1'

  const res = await route.POST(post('http://localhost/api/templates', templateBody('brandArchived')))
  assert.equal(res.status, 403, 'archived brands keep history but take no new work')
  const body = await res.json()
  assert.match(body.error, /archived/i, 'the refusal must say why, so it is actionable')
  assert.equal(h.prisma.emailTemplate.rows.length, 0)
})

test('a member reaches only their own template, and an admin reaches both', async () => {
  const h = await setup()
  const item = h.load<TemplateItemRoute>('app/api/templates/[id]/route.js')
  await h.prisma.emailTemplate.create({ data: { id: 'tpl-mine', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1', name: 'Mine', subject: 's', body: 'b', variables: [] } })
  await h.prisma.emailTemplate.create({ data: { id: 'tpl-theirs', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'admin1', name: 'Theirs', subject: 's', body: 'b', variables: [] } })

  actorId = 'owner1'
  assert.equal((await item.GET(new NextRequest('http://localhost/x'), { params: Promise.resolve({ id: 'tpl-mine' }) })).status, 200)
  assert.equal(
    (await item.PATCH(patch('http://localhost/x', { name: 'Renamed' }), { params: Promise.resolve({ id: 'tpl-mine' }) })).status,
    200,
    'a member must be able to edit what they own',
  )

  // A colleague's template, in a brand the member *is* assigned to. Brand
  // membership is not ownership: this is the pair of checks that must stay
  // separate.
  for (const call of [
    () => item.GET(new NextRequest('http://localhost/x'), { params: Promise.resolve({ id: 'tpl-theirs' }) }),
    () => item.PATCH(patch('http://localhost/x', { name: 'Hijacked' }), { params: Promise.resolve({ id: 'tpl-theirs' }) }),
    () => item.DELETE(del('http://localhost/x'), { params: Promise.resolve({ id: 'tpl-theirs' }) }),
  ]) {
    assert.equal((await call()).status, 404, 'a colleague’s template must read as absent')
  }
  assert.equal(
    h.prisma.emailTemplate.rows.find((r) => r['id'] === 'tpl-theirs')?.['name'],
    'Theirs',
    'a refused edit still changed the row',
  )

  actorId = 'admin1'
  assert.equal((await item.GET(new NextRequest('http://localhost/x'), { params: Promise.resolve({ id: 'tpl-mine' }) })).status, 200,
    'an admin stays workspace-scoped across owners')
})

test('a member deletes their own template and nobody else’s', async () => {
  const h = await setup()
  const item = h.load<TemplateItemRoute>('app/api/templates/[id]/route.js')
  await h.prisma.emailTemplate.create({ data: { id: 'tpl-mine', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1', name: 'Mine', subject: 's', body: 'b', variables: [] } })
  actorId = 'owner1'

  assert.equal((await item.DELETE(del('http://localhost/x'), { params: Promise.resolve({ id: 'tpl-mine' }) })).status, 200)
  assert.equal(h.prisma.emailTemplate.rows.length, 0)
})

test('editing a template whose brand was archived is refused', async () => {
  const h = await setup()
  const item = h.load<TemplateItemRoute>('app/api/templates/[id]/route.js')
  await h.prisma.emailTemplate.create({ data: { id: 'tpl-old', workspaceId: 'ws1', brandId: 'brandArchived', ownerId: 'owner1', name: 'Old', subject: 's', body: 'b', variables: [] } })
  actorId = 'owner1'

  assert.equal(
    (await item.PATCH(patch('http://localhost/x', { name: 'Revived' }), { params: Promise.resolve({ id: 'tpl-old' }) })).status,
    404,
    'rewriting copy for an archived brand is new work',
  )
  // Deleting stays available, so an archived brand's leftovers can be cleared.
  assert.equal((await item.DELETE(del('http://localhost/x'), { params: Promise.resolve({ id: 'tpl-old' }) })).status, 200)
})

// ── sender accounts ─────────────────────────────────────────────────────────

test('a member creates a sender account that starts disabled and cold', async () => {
  const h = await setup()
  const route = h.load<SendersRoute>('app/api/sender-accounts/route.js')
  actorId = 'owner1'

  const res = await route.POST(post('http://localhost/api/sender-accounts', senderBody('brand1')))
  assert.equal(res.status, 201)

  const created = (await res.json()).data
  assert.equal(created.ownerId, 'owner1')
  assert.equal(created.brandId, 'brand1')
  // The schema defaults are `isActive: true` / COLD. Relying on them would let a
  // freshly typed address be picked up by the next send before anyone confirmed
  // the domain, so the create path pins both explicitly.
  assert.equal(created.isActive, false, 'a new sender must not be live on creation')
  assert.equal(created.warmupStatus, 'COLD')
  assert.deepEqual(h.provider.calls, [], 'adding a sender contacted an email provider')
})

test('a member cannot create a sender account outside their assigned active brands', async () => {
  const h = await setup()
  const route = h.load<SendersRoute>('app/api/sender-accounts/route.js')
  actorId = 'owner1'
  const before = h.prisma.senderAccount.rows.length

  assert.equal((await route.POST(post('http://localhost/x', senderBody('brand2')))).status, 404)
  assert.equal((await route.POST(post('http://localhost/x', senderBody('brandOther')))).status, 404)
  assert.equal((await route.POST(post('http://localhost/x', senderBody('brandArchived')))).status, 403)
  assert.equal(h.prisma.senderAccount.rows.length, before, 'a refused create still wrote a row')
  assert.deepEqual(h.provider.calls, [])
})

test('members can read and manage only their own mailbox on a shared brand', async () => {
  const h = await setup()
  const item = h.load<SenderItemRoute>('app/api/sender-accounts/[id]/route.js')
  const before = h.prisma.senderAccount.rows.length
  await h.prisma.senderAccount.create({ data: { id: 'snd-mine', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1', email: 'mine@example.invalid', name: 'Mine', isActive: false, warmupStatus: 'COLD', dailyLimit: 50, dailySent: 0 } })
  await h.prisma.senderAccount.create({ data: { id: 'snd-theirs', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'admin1', email: 'theirs@example.invalid', name: 'Theirs', isActive: true, warmupStatus: 'COLD', dailyLimit: 50, dailySent: 0 } })

  actorId = 'owner1'
  assert.equal((await item.PATCH(patch('http://localhost/x', { name: 'Renamed' }), { params: Promise.resolve({ id: 'snd-mine' }) })).status, 200)

  const readSender = async (id: string) => (await item.GET(new NextRequest('http://localhost/x'), { params: Promise.resolve({ id }) })).status
  assert.equal(await readSender('snd-mine'), 200)
  assert.equal(await readSender('snd-theirs'), 404)
  for (const call of [
    () => item.PATCH(patch('http://localhost/x', { isActive: true }), { params: Promise.resolve({ id: 'snd-theirs' }) }),
    () => item.DELETE(del('http://localhost/x'), { params: Promise.resolve({ id: 'snd-theirs' }) }),
  ]) {
    assert.equal((await call()).status, 404)
  }
  assert.equal(
    h.prisma.senderAccount.rows.find((r) => r['id'] === 'snd-theirs')?.['name'],
    'Theirs',
    'a refused edit still changed the row',
  )

  assert.equal((await item.DELETE(del('http://localhost/x'), { params: Promise.resolve({ id: 'snd-mine' }) })).status, 200)
  assert.equal(h.prisma.senderAccount.rows.length, before + 1, 'delete removed more than the one record')

  actorId = 'admin1'
  assert.equal((await item.PATCH(patch('http://localhost/x', { name: 'Admin edit' }), { params: Promise.resolve({ id: 'snd-theirs' }) })).status, 200,
    'an admin keeps workspace-wide management')
})

test('losing a brand assignment withdraws access to records already created in it', async () => {
  const h = await setup()
  const item = h.load<TemplateItemRoute>('app/api/templates/[id]/route.js')
  await h.prisma.emailTemplate.create({ data: { id: 'tpl-mine', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1', name: 'Mine', subject: 's', body: 'b', variables: [] } })
  actorId = 'owner1'
  assert.equal((await item.GET(new NextRequest('http://localhost/x'), { params: Promise.resolve({ id: 'tpl-mine' }) })).status, 200)

  await h.prisma.brandMembership.deleteMany({ where: { userId: 'owner1', brandId: 'brand1' } })

  // Ownership alone is not enough — brand access is re-derived per request.
  assert.equal((await item.GET(new NextRequest('http://localhost/x'), { params: Promise.resolve({ id: 'tpl-mine' }) })).status, 404)
  assert.equal((await item.PATCH(patch('http://localhost/x', { name: 'X' }), { params: Promise.resolve({ id: 'tpl-mine' }) })).status, 404)
})

// ── template list: admin oversight and usage ────────────────────────────────

test('admins list every template in the brand with its creator; members list only their own', async () => {
  const h = await setup()
  const route = h.load<TemplatesRoute>('app/api/templates/route.js')
  await h.prisma.emailTemplate.create({ data: { id: 'tpl-member', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1', name: 'Member copy', subject: 's', body: 'b', variables: [] } })
  await h.prisma.emailTemplate.create({ data: { id: 'tpl-admin', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'admin1', name: 'Admin copy', subject: 's', body: 'b', variables: [] } })

  // Two sent emails and one failed through a campaign; one sent through a batch step.
  await h.prisma.campaign.create({ data: { id: 'cmp1', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1', templateId: 'tpl-member' } })
  await h.prisma.batchStep.create({ data: { id: 'st1', batchId: 'bat1', stepNumber: 1, templateId: 'tpl-member', subject: 's', body: 'b' } })
  const log = (id: string, extra: Record<string, unknown>) => h.prisma.emailLog.create({ data: {
    id, idempotencyKey: id, workspaceId: 'ws1', brandId: 'brand1', leadId: 'lead1', ownerId: 'owner1',
    campaignId: null, batchStepNumber: null, status: 'SENT', ...extra,
  } })
  await log('e1', { campaignId: 'cmp1' })
  await log('e2', { campaignId: 'cmp1' })
  await log('e3', { campaignId: 'cmp1', status: 'FAILED' })
  await log('e4', { batchId: 'bat1', batchStepNumber: 1 })

  const list = async (url = 'http://localhost/api/templates') => {
    const res = await route.GET(new NextRequest(url))
    assert.equal(res.status, 200)
    return ((await res.json()) as { data: { items: Array<{ id: string; createdByName: string | null; timesUsed: number }> } }).data.items
  }

  actorId = 'admin1'
  const all = await list()
  assert.deepEqual(all.map((t) => t.id).sort(), ['tpl-admin', 'tpl-member'])
  const member = all.find((t) => t.id === 'tpl-member')!
  assert.equal(member.createdByName, 'Olive Owner')
  assert.equal(member.timesUsed, 3, 'sent campaign and batch emails count; a failed one does not')
  assert.equal(all.find((t) => t.id === 'tpl-admin')!.timesUsed, 0)

  // The send dialog asks for `mine`: an admin is not offered a colleague's copy.
  assert.deepEqual((await list('http://localhost/api/templates?mine=1')).map((t) => t.id), ['tpl-admin'])

  actorId = 'owner1'
  const own = await list()
  assert.deepEqual(own.map((t) => t.id), ['tpl-member'])
  assert.equal(own[0]!.timesUsed, 3)
})
