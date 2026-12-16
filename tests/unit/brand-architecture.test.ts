import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { Role } from '@prisma/client'
import type { Actor } from '@/lib/server/authz'
import { createHarness, seedBasics } from './helpers/service-harness'

const member: Actor = { userId: 'owner1', workspaceId: 'ws1', role: Role.USER, isAdmin: false, name: 'Member', email: 'member@example.invalid' }
const admin: Actor = { ...member, userId: 'admin1', role: Role.ADMIN, isAdmin: true }

async function setup() {
  const h = createHarness()
  await seedBasics(h.prisma)
  await h.prisma.brand.create({ data: { id: 'brand2', workspaceId: 'ws1', name: 'Pentium Solution', slug: 'pentium-solution' } })
  await h.prisma.brand.create({ data: { id: 'brand3', workspaceId: 'ws2', name: 'Other', slug: 'other' } })
  return h
}

test('brand access distinguishes workspace admin, member assignment, and owner privacy', async () => {
  const h = await setup()
  const access = h.load<typeof import('@/lib/server/brandAccess')>('lib/server/brandAccess.js')
  assert.deepEqual(await access.listAccessibleBrandIds(admin), ['brand1', 'brand2'])
  assert.deepEqual(await access.listAccessibleBrandIds(member), ['brand1'])
  for (const brand of ['brand2', 'brand3', 'missing']) {
    const result = await access.requireBrandAccess(member, brand)
    assert.equal(result.ok, false)
    if (!result.ok) assert.equal(result.error.status, 404)
  }
  assert.equal(access.canAccessBrandRecord(member, ['brand1'], { workspaceId: 'ws1', brandId: 'brand1', ownerId: 'admin1' }), false)
  assert.equal(access.canAccessBrandRecord(admin, ['brand1'], { workspaceId: 'ws2', brandId: 'brand1' }), false)
  assert.deepEqual(access.scopedBrandIds(await access.resolveBrandContext(admin, 'http://localhost/api/leads?brandId=brand2')), ['brand2'])
  assert.deepEqual(access.scopedBrandIds(await access.resolveBrandContext(member, 'http://localhost/api/leads?brandId=brand2')), [])
})

test('removing membership removes future access and retains operational history', async () => {
  const h = await setup()
  const brands = h.load<typeof import('@/lib/db/brands')>('lib/db/brands.js')
  const access = h.load<typeof import('@/lib/server/brandAccess')>('lib/server/brandAccess.js')
  assert.equal(await brands.removeMemberBrand({ workspaceId: 'ws1', userId: member.userId, brandId: 'brand1' }), true)
  assert.deepEqual(await access.listAccessibleBrandIds(member), [])
  assert.equal(h.prisma.lead.rows.length, 1)
  assert.equal((await access.requireBrandAccess(member, 'brand1')).ok, false)
})

test('archiving preserves readable history but refuses starting new work', async () => {
  const h = await setup()
  await h.prisma.brand.update({ where: { id: 'brand1' }, data: { status: 'ARCHIVED' } })
  const access = h.load<typeof import('@/lib/server/brandAccess')>('lib/server/brandAccess.js')
  assert.equal((await access.requireBrandAccess(member, 'brand1')).ok, true)
  assert.equal((await access.requireBrandAccess(member, 'brand1', { requireActive: true })).ok, false)
  assert.deepEqual(await access.listAccessibleBrandIds(member), [])
  assert.deepEqual(await access.listAccessibleBrandIds(member, { includeArchived: true }), ['brand1'])
})

test('member creation validates unique active assignments and rolls back failed membership writes', async () => {
  const h = await setup()
  const users = h.load<typeof import('@/lib/db/users')>('lib/db/users.js')
  const data = { name: 'New Member', email: 'new@example.invalid', passwordHash: 'fabricated-test-hash', role: Role.USER, workspaceId: 'ws1' }
  await assert.rejects(users.createMemberWithBrands(data, [], 'admin1'), /at least one/)
  await assert.rejects(users.createMemberWithBrands(data, ['brand1', 'brand1'], 'admin1'), /Duplicate/)
  await assert.rejects(users.createMemberWithBrands(data, ['brand3'], 'admin1'), /active brands/)
  const before = h.prisma.user.rows.length
  const original = h.prisma.brandMembership.createMany
  h.prisma.brandMembership.createMany = async () => { throw new Error('membership write failed') }
  await assert.rejects(users.createMemberWithBrands(data, ['brand1'], 'admin1'), /membership write failed/)
  assert.equal(h.prisma.user.rows.length, before)
  h.prisma.brandMembership.createMany = original
  const created = await users.createMemberWithBrands(data, ['brand1', 'brand2'], 'admin1')
  assert.equal(h.prisma.brandMembership.rows.filter(r => r.userId === created.id).length, 2)
})

test('lead unique key separates brands and owners but rejects duplicate relationships', async () => {
  const h = await setup()
  const base = { workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1', normalizedEmail: 'same@example.invalid' }
  await h.prisma.lead.create({ data: base })
  await assert.rejects(h.prisma.lead.create({ data: base }), /Unique/)
  await h.prisma.lead.create({ data: { ...base, brandId: 'brand2' } })
  await h.prisma.lead.create({ data: { ...base, ownerId: 'admin1' } })
  assert.equal(h.prisma.lead.rows.filter(r => r.normalizedEmail === base.normalizedEmail).length, 3)
  await assert.rejects(h.prisma.brandMembership.create({ data: { workspaceId: 'ws1', brandId: 'brand1', userId: 'owner1' } }), /Unique/)
})

test('stored import brand is authoritative and membership revocation blocks confirmation', async () => {
  const h = await setup()
  await h.prisma.leadImportPreview.create({ data: {
    id: 'preview1', workspaceId: 'ws1', brandId: 'brand1', createdById: 'owner1', targetOwnerId: 'owner1',
    confirmedAt: null, importedCount: 0, expiresAt: new Date(Date.now() + 60000),
    summaryJson: { totalRows: 1, valid: 1, invalid: 0, imported: 0, skipped: 0 },
    rowsJson: [{ email: 'imported@example.invalid', firstName: 'Import', errors: [] }],
  } })
  const imports = h.load<typeof import('@/lib/server/leadImport')>('lib/server/leadImport.js')
  const input = { previewId: 'preview1', workspaceId: 'ws1', actorId: 'owner1', brandId: 'brand2' }
  const result = await imports.confirmPreview(input)
  assert.equal(result.ok, true)
  assert.equal(h.prisma.lead.rows.find(r => r.email === 'imported@example.invalid')?.brandId, 'brand1')
  await h.prisma.brandMembership.deleteMany({ where: { userId: 'owner1' } })
  assert.equal((await imports.confirmPreview(input)).ok, false)
})

test('import failure rolls back both preview claim and inserted leads', async () => {
  const h = await setup()
  await h.prisma.leadImportPreview.create({ data: {
    id: 'preview1', workspaceId: 'ws1', brandId: 'brand1', createdById: 'owner1', targetOwnerId: 'owner1',
    confirmedAt: null, importedCount: 0, expiresAt: new Date(Date.now() + 60000), summaryJson: {},
    rowsJson: [{ email: 'new@example.invalid', errors: [] }],
  } })
  const imports = h.load<typeof import('@/lib/server/leadImport')>('lib/server/leadImport.js')
  h.prisma.lead.createMany = async () => { throw new Error('insert failed') }
  await assert.rejects(imports.confirmPreview({ previewId: 'preview1', workspaceId: 'ws1', actorId: 'owner1' }), /insert failed/)
  assert.equal(h.prisma.leadImportPreview.rows[0]?.confirmedAt, null)
  assert.equal(h.prisma.lead.rows.length, 1)
})

test('real email history route resolves actor workspace and combines brand and historical owner filters', async () => {
  const h = await setup()
  process.env.EMAIL_DELIVERY_ENABLED = 'false'
  await h.prisma.emailLog.create({ data: { id: 'own', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1', sentById: 'owner1' } })
  await h.prisma.emailLog.create({ data: { id: 'other-owner', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'admin1', sentById: 'admin1' } })
  await h.prisma.emailLog.create({ data: { id: 'unassigned', workspaceId: 'ws1', brandId: 'brand2', ownerId: 'owner1', sentById: 'owner1' } })
  let actorId = 'owner1'
  const authPath = path.resolve(__dirname, '../../lib/auth/withAuth.js')
  require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: {
    withAuth: (handler: (req: NextRequest, ctx: { userId: string; workspaceId: string }) => Promise<Response>) =>
      (req: NextRequest) => handler(req, { userId: actorId, workspaceId: 'forged' }),
  } } as NodeJS.Module
  const route = h.load<typeof import('../../app/api/emails/route')>('app/api/emails/route.js')
  const read = async (query = '') => {
    const response = await route.GET(new NextRequest('http://localhost/api/emails' + query))
    assert.equal(response.status, 200)
    const body = await response.json()
    return body.data.items.map((row: { id: string }) => row.id).sort()
  }
  assert.deepEqual(await read(), ['own'])
  assert.deepEqual(await read('?brandId=brand2'), [])
  actorId = 'admin1'
  assert.deepEqual(await read('?brandId=brand2'), ['unassigned'])
  assert.deepEqual(await read(), ['other-owner', 'own', 'unassigned'])
  actorId = 'owner1'
  await h.prisma.brandMembership.deleteMany({ where: { userId: 'owner1' } })
  assert.deepEqual(await read(), [])
  assert.equal(h.provider.calls.length, 0)
})

test('dispatcher refuses archived and revoked brands without taking quota or calling a provider', async () => {
  const h = await setup()
  const dispatch = h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js')
  await h.prisma.brand.update({ where: { id: 'brand1' }, data: { status: 'ARCHIVED' } })
  const input = { workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1', leadId: 'lead1', senderAccountId: 'snd1', subject: 'Subject', body: 'Body', source: 'MANUAL' as const, idempotencyKey: 'brand-denied' }
  assert.equal((await dispatch.dispatchOutreach(input)).ok, false)
  await h.prisma.brand.update({ where: { id: 'brand1' }, data: { status: 'ACTIVE' } })
  await h.prisma.brandMembership.deleteMany({ where: { userId: 'owner1' } })
  assert.equal((await dispatch.dispatchOutreach(input)).ok, false)
  assert.equal(h.prisma.senderDayUsage.rows.length, 0)
  assert.equal(h.provider.calls.length, 0)
})

test('brandId=all lists senders from every accessible brand', async () => {
  const h = await setup()
  const access = h.load<typeof import('@/lib/server/brandAccess')>('lib/server/brandAccess.js')
  // "all" is the All Brands filter: it must widen to the whole accessible
  // set, never narrow to nothing.
  assert.deepEqual(
    access.scopedBrandIds(await access.resolveBrandContext(admin, 'http://localhost/api/sender-accounts?brandId=all')),
    ['brand1', 'brand2'],
  )
  assert.deepEqual(
    access.scopedBrandIds(await access.resolveBrandContext(member, 'http://localhost/api/sender-accounts?brandId=all')),
    ['brand1'],
  )
  // Panels must key their list cache by the selected brand and wait for the
  // brand context, or an empty list fetched early stays cached under
  // All Brands and hides existing senders.
  const fs = await import('node:fs')
  for (const file of [
    'components/sender-accounts/SenderAccountsPanel.tsx',
    'components/templates/TemplatesPanel.tsx',
    'components/campaigns/CampaignsPanel.tsx',
    'components/batches/BatchesPanel.tsx',
    'app/leads/page.tsx',
  ]) {
    const source = fs.readFileSync(path.resolve(__dirname, '../..', file), 'utf8')
    assert.match(source, /ready \? \['(sender-accounts|templates|campaigns|batches|leads)', selectedId/, file)
  }
})
