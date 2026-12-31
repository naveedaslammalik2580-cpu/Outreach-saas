import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { Role } from '@prisma/client'
import { createTemplateSchema, updateTemplateSchema } from '@/lib/api/validation'
import { createHarness, seedBasics } from './helpers/service-harness'
import type { Actor } from '@/lib/server/authz'

const ids = {
  active: '11111111-1111-4111-8111-111111111111',
  otherBrand: '22222222-2222-4222-8222-222222222222',
  otherWorkspace: '33333333-3333-4333-8333-333333333333',
  inactive: '44444444-4444-4444-8444-444444444444',
  missing: '55555555-5555-4555-8555-555555555555',
}
const base = { brandId: 'brand1', subject: 'Hello', body: 'Original copy' }
const actor: Actor = { userId: 'owner1', workspaceId: 'ws1', role: Role.USER, isAdmin: false, name: 'Member', email: 'member@example.invalid' }
const request = (method: string, body?: unknown, path = '/api/templates') => new NextRequest(`http://localhost${path}`, {
  method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
})

async function setup() {
  const h = createHarness()
  await seedBasics(h.prisma)
  await h.prisma.brand.create({ data: { id: 'brand2', workspaceId: 'ws1', name: 'Other brand', slug: 'other-brand' } })
  await h.prisma.brand.create({ data: { id: 'brand3', workspaceId: 'ws2', name: 'Other workspace', slug: 'other-workspace' } })
  for (const [key, id] of Object.entries(ids).filter(([key]) => key !== 'missing')) {
    await h.prisma.emailSignature.create({ data: {
      id, brandId: key === 'otherBrand' ? 'brand2' : key === 'otherWorkspace' ? 'brand3' : 'brand1',
      workspaceId: key === 'otherWorkspace' ? 'ws2' : 'ws1', name: key,
      isActive: key !== 'inactive', isBrandDefault: key === 'active', bannerToken: id,
      bannerImageData: Buffer.from('image bytes that must never enter template JSON'),
    } })
  }
  const authPath = path.resolve(__dirname, '../../lib/auth/withAuth.js')
  require.cache[authPath] = { id: authPath, filename: authPath, loaded: true,
    exports: { withAuth: (handler: (req: NextRequest, context: unknown) => Promise<Response>) => (req: NextRequest) => handler(req, { userId: 'owner1', workspaceId: 'forged' }) },
  } as NodeJS.Module
  return { ...h,
    route: h.load<typeof import('../../app/api/templates/route')>('app/api/templates/route.js'),
    item: h.load<typeof import('../../app/api/templates/[id]/route')>('app/api/templates/[id]/route.js'),
    signatures: h.load<typeof import('@/lib/server/signatures')>('lib/server/signatures.js'),
    templates: h.load<typeof import('@/lib/db/templates')>('lib/db/templates.js'),
  }
}

test('legacy create input defaults to NONE; partial updates never invent a configuration', () => {
  const legacy = createTemplateSchema.parse(base)
  assert.equal(legacy.signatureMode, 'NONE')
  assert.equal(legacy.signatureId, null)
  assert.deepEqual(updateTemplateSchema.parse({ subject: 'New subject' }), { subject: 'New subject' })
  assert.deepEqual(updateTemplateSchema.parse({ signatureMode: 'BRAND_DEFAULT' }), { signatureMode: 'BRAND_DEFAULT', signatureId: null })
})

test('mode/id combinations are validated on create and edit', () => {
  for (const bad of [
    { signatureMode: 'SPECIFIC' }, { signatureMode: 'SPECIFIC', signatureId: null },
    { signatureMode: 'NONE', signatureId: ids.active }, { signatureMode: 'BRAND_DEFAULT', signatureId: ids.active },
    { signatureMode: 'UNKNOWN' }, { signatureId: ids.active }, { signatureId: null },
  ]) {
    assert.equal(updateTemplateSchema.safeParse(bad).success, false, JSON.stringify(bad))
    if (Object.keys(bad).length > 1 || 'signatureMode' in bad || bad.signatureId !== null) {
      assert.equal(createTemplateSchema.safeParse({ ...base, ...bad }).success, false)
    }
  }
})

for (const mode of ['NONE', 'BRAND_DEFAULT', 'SPECIFIC'] as const) {
  test(`real POST route creates ${mode} configuration with no banner or provider data`, async () => {
    const h = await setup()
    const res = await h.route.POST(request('POST', { ...base, signatureMode: mode, signatureId: mode === 'SPECIFIC' ? ids.active : null, workspaceId: 'forged' }))
    assert.equal(res.status, 201, await res.clone().text())
    const row = (await res.json()).data
    assert.equal(row.signatureMode, mode)
    assert.equal(row.signatureId, mode === 'SPECIFIC' ? ids.active : null)
    assert.equal(row.workspaceId, 'ws1')
    assert.equal(row.body, base.body)
    assert.equal('bannerImageData' in row, false)
    assert.equal('signature' in row, false)
    assert.equal(h.provider.calls.length, 0)
  })
}

for (const kind of ['otherBrand', 'otherWorkspace', 'inactive', 'missing'] as const) {
  test(`template assignment rejects a ${kind} signature on create and edit`, async () => {
    const h = await setup()
    const bad = { signatureMode: 'SPECIFIC', signatureId: ids[kind] }
    assert.equal((await h.route.POST(request('POST', { ...base, ...bad }))).status, 404)
    const created = await h.route.POST(request('POST', base))
    const row = (await created.json()).data
    assert.equal((await h.item.PATCH(request('PATCH', bad), { params: Promise.resolve({ id: row.id }) })).status, 404)
    assert.equal(h.prisma.emailTemplate.rows[0]?.signatureMode, 'NONE')
    assert.equal(h.prisma.emailTemplate.rows.length, 1)
  })
}

test('edit switches between modes and clears the id; ordinary edits retain the current selection', async () => {
  const h = await setup()
  const row = (await (await h.route.POST(request('POST', base))).json()).data
  for (const config of [
    { signatureMode: 'SPECIFIC', signatureId: ids.active },
    { signatureMode: 'BRAND_DEFAULT', signatureId: null },
    { signatureMode: 'NONE', signatureId: null },
  ]) {
    const changed = await h.item.PATCH(request('PATCH', config), { params: Promise.resolve({ id: row.id }) })
    assert.equal(changed.status, 200)
    const changedData = (await changed.json()).data
    assert.equal(changedData.signatureMode, config.signatureMode)
    assert.equal(changedData.signatureId, config.signatureId)
    const edited = await h.item.PATCH(request('PATCH', { subject: 'Edited subject' }), { params: Promise.resolve({ id: row.id }) })
    const editedData = (await edited.json()).data
    assert.equal(editedData.signatureMode, config.signatureMode)
    assert.equal(editedData.signatureId, config.signatureId)
  }
})

test('deactivation retains references and copy-only edits; inactive signatures are excluded from the picker endpoint', async () => {
  const h = await setup()
  const row = (await (await h.route.POST(request('POST', { ...base, signatureMode: 'SPECIFIC', signatureId: ids.active }))).json()).data
  await h.prisma.emailSignature.update({ where: { id: ids.active }, data: { isActive: false } })
  assert.equal((await h.item.PATCH(request('PATCH', { body: 'Copy only' }), { params: Promise.resolve({ id: row.id }) })).status, 200)
  assert.equal(h.prisma.emailTemplate.rows[0]?.signatureId, ids.active)
  assert.deepEqual(await h.signatures.listSignatures(actor, 'http://localhost/api/signatures?brandId=brand1&active=true'), [])
  assert.equal((await h.route.POST(request('POST', { ...base, signatureMode: 'SPECIFIC', signatureId: ids.active }))).status, 404)
})

test('referenced deletion returns 409; clearing references permits deletion and Brand Default never pins an id', async () => {
  const h = await setup()
  const row = (await (await h.route.POST(request('POST', { ...base, signatureMode: 'SPECIFIC', signatureId: ids.active }))).json()).data
  const blocked = await h.signatures.deleteSignature(actor, ids.active)
  assert.equal(blocked.ok, false)
  if (!blocked.ok) assert.equal(blocked.status, 409)
  assert.equal(h.prisma.emailSignature.rows.some(row => row.id === ids.active), true)
  await h.item.PATCH(request('PATCH', { signatureMode: 'BRAND_DEFAULT' }), { params: Promise.resolve({ id: row.id }) })
  assert.equal((await h.signatures.deleteSignature(actor, ids.active)).ok, true)
  assert.equal(h.prisma.emailTemplate.rows[0]?.signatureMode, 'BRAND_DEFAULT')
  assert.equal(h.prisma.emailTemplate.rows[0]?.signatureId, null)
})

test('unauthorized actors and revoked members cannot assign signatures or edit colleague templates', async () => {
  const h = await setup()
  const config = { signatureMode: 'SPECIFIC', signatureId: ids.active }
  await h.prisma.emailTemplate.create({ data: { ...base, id: 'colleague', ownerId: 'admin1', workspaceId: 'ws1' } })
  assert.equal((await h.item.PATCH(request('PATCH', config), { params: Promise.resolve({ id: 'colleague' }) })).status, 404)
  const row = (await (await h.route.POST(request('POST', base))).json()).data
  await h.prisma.brandMembership.deleteMany({ where: { userId: 'owner1' } })
  assert.equal((await h.route.POST(request('POST', { ...base, ...config }))).status, 404)
  assert.equal((await h.item.PATCH(request('PATCH', config), { params: Promise.resolve({ id: row.id }) })).status, 404)
  assert.equal(await h.templates.updateTemplate(row.id, { signatureMode: 'SPECIFIC', signatureId: ids.active }, actor), null)
})

test('GET/list responses retain minimal signature configuration and template deletion leaves signatures intact', async () => {
  const h = await setup()
  const row = (await (await h.route.POST(request('POST', { ...base, signatureMode: 'SPECIFIC', signatureId: ids.active }))).json()).data
  const detail = (await (await h.item.GET(request('GET'), { params: Promise.resolve({ id: row.id }) })).json()).data
  assert.equal(detail.signatureId, ids.active)
  const listing = (await (await h.route.GET(request('GET'))).json()).data.items
  assert.equal(listing[0].signatureMode, 'SPECIFIC')
  assert.equal(JSON.stringify(listing).includes('bannerImageData'), false)
  assert.equal((await h.item.DELETE(request('DELETE'), { params: Promise.resolve({ id: row.id }) })).status, 200)
  assert.equal(h.prisma.emailSignature.rows.some(row => row.id === ids.active), true)
  assert.equal(h.provider.calls.length, 0)
})
