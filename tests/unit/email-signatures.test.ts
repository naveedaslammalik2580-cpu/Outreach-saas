import test from 'node:test'
import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'
import { Role } from '@prisma/client'
import { signatureSchema, signaturePreviewUrl, BANNER_MAX_BYTES } from '@/lib/templates/signatureValidation'
import { readSignatureUpload, validateSignatureBanner } from '@/lib/server/signatureUpload'
import type { Actor } from '@/lib/server/authz'
import { createHarness, seedBasics } from './helpers/service-harness'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64')
const input = { ...signatureSchema.parse({ brandId: '11111111-1111-4111-8111-111111111111', name: 'Team' }), brandId: 'brand1' }
const member: Actor = { userId: 'owner1', workspaceId: 'ws1', role: Role.USER, isAdmin: false, name: 'Member', email: 'member@example.invalid' }
const admin: Actor = { ...member, userId: 'admin1', role: Role.ADMIN, isAdmin: true }
const banner = { bytes: png, mimeType: 'image/png' }

async function setup() {
  const h = createHarness()
  await seedBasics(h.prisma)
  await h.prisma.brand.create({ data: { id: 'brand2', workspaceId: 'ws1', name: 'Second', slug: 'second' } })
  await h.prisma.brand.create({ data: { id: 'other', workspaceId: 'ws2', name: 'Other', slug: 'other' } })
  // The fake tests authorization and state changes. PostgreSQL tests separately
  // exercise the real row lock, concurrent defaults, RLS, and foreign keys.
  Object.assign(h.prisma, { $queryRaw: async () => [] })
  process.env.NEXT_PUBLIC_APP_URL = 'https://outreach.example.invalid'
  const service = h.load<typeof import('@/lib/server/signatures')>('lib/server/signatures.js')
  return { ...h, service }
}

test('signature input restricts URL schemes and rejects tenant/provider/template injection', () => {
  assert.equal(signaturePreviewUrl('https://deployment.example.invalid/api/signature-banners/11111111-1111-4111-8111-111111111111'), '/api/signature-banners/11111111-1111-4111-8111-111111111111')
  const valid = { brandId: '11111111-1111-4111-8111-111111111111', name: ' Team ' }
  assert.equal(signatureSchema.parse(valid).name, 'Team')
  for (const field of ['bannerLink', 'websiteUrl', 'linkedinUrl', 'facebookUrl', 'instagramUrl', 'xUrl']) {
    for (const url of ['javascript:alert(1)', 'data:text/html,test', '//example.com', 'https://user:pass@example.com']) {
      assert.equal(signatureSchema.safeParse({ ...valid, [field]: url }).success, false)
    }
    assert.equal(signatureSchema.safeParse({ ...valid, [field]: 'https://example.com' }).success, true)
  }
  for (const key of ['workspaceId', 'providerId', 'templateId', 'bannerImageUrl']) {
    assert.equal(signatureSchema.safeParse({ ...valid, [key]: 'injected' }).success, false)
  }
  assert.equal(signatureSchema.safeParse({ ...valid, name: '   ' }).success, false)
})

test('banner validation preserves bytes and rejects spoofed, truncated and oversized uploads', () => {
  assert.deepEqual(validateSignatureBanner(png, 'image/png').bytes, png)
  assert.throws(() => validateSignatureBanner(png, 'image/jpeg'))
  assert.throws(() => validateSignatureBanner(Buffer.from('<svg onload="alert(1)"/>'), 'image/png'))
  assert.throws(() => validateSignatureBanner(png.subarray(0, 30), 'image/png'))
  assert.throws(() => validateSignatureBanner(Buffer.alloc(BANNER_MAX_BYTES + 1), 'image/png'))
  assert.throws(() => validateSignatureBanner(Buffer.alloc(0), 'image/png'))
})

test('multipart upload validates metadata and supports keeping the existing banner on edit', async () => {
  const form = new FormData()
  form.set('metadata', JSON.stringify({ ...input, brandId: '11111111-1111-4111-8111-111111111111' }))
  form.set('banner', new Blob([png], { type: 'image/png' }), 'banner.png')
  const parsed = await readSignatureUpload(new NextRequest('http://localhost/api/signatures', { method: 'POST', body: form }))
  assert.deepEqual(parsed.banner?.bytes, png)
  form.delete('banner')
  assert.equal((await readSignatureUpload(new NextRequest('http://localhost/api/signatures', { method: 'PATCH', body: form }))).banner, undefined)
  form.append('metadata', '{}')
  await assert.rejects(readSignatureUpload(new NextRequest('http://localhost/api/signatures', { method: 'POST', body: form })))
})

test('multipart streaming limits reject oversized bodies without a Content-Length', async () => {
  const oversized = new Blob([Buffer.alloc(BANNER_MAX_BYTES + 65537)])
  const request = new NextRequest('http://localhost/api/signatures', { method: 'POST', body: oversized, headers: { 'Content-Type': 'multipart/form-data; boundary=test' } })
  await assert.rejects(readSignatureUpload(request), /2 MB/)
})

test('signatures share brand access but never widen to unassigned brands or other workspaces', async () => {
  const h = await setup()
  assert.equal((await h.service.saveSignature(member, input, banner)).ok, true)
  assert.equal((await h.service.saveSignature(member, { ...input, brandId: 'brand2' }, banner)).ok, false)
  assert.equal((await h.service.saveSignature(admin, { ...input, brandId: 'other' }, banner)).ok, false)
  assert.equal((await h.service.saveSignature(admin, { ...input, brandId: 'brand2' }, banner)).ok, true)
  const rows = await h.service.listSignatures(member, 'http://localhost/api/signatures')
  assert.equal(rows.length, 1)
  assert.equal('bannerImageData' in rows[0]!, false)
  assert.deepEqual(await h.service.listSignatures(member, 'http://localhost/api/signatures?brandId=brand2'), [])
  assert.equal((await h.service.listSignatures(admin, 'http://localhost/api/signatures')).length, 2)
  assert.equal(h.provider.calls.length, 0)
})

test('default replacement clears the previous default only within its brand', async () => {
  const h = await setup()
  await h.service.saveSignature(admin, { ...input, isBrandDefault: true }, banner)
  await h.service.saveSignature(admin, { ...input, brandId: 'brand2', isBrandDefault: true }, banner)
  const result = await h.service.saveSignature(member, { ...input, name: 'New default', isBrandDefault: true }, banner)
  assert.equal(result.ok, true)
  assert.equal(h.prisma.emailSignature.rows.filter(r => r.brandId === 'brand1' && r.isBrandDefault).length, 1)
  assert.equal(h.prisma.emailSignature.rows.find(r => r.brandId === 'brand2')?.isBrandDefault, true)
  const oldDefault = h.prisma.emailSignature.rows.find(r => r.name === 'Team' && r.brandId === 'brand1')!
  assert.equal(oldDefault.isBrandDefault, false)
})

test('failed replacement rolls back clearing the previous default', async () => {
  const h = await setup()
  await h.service.saveSignature(member, { ...input, isBrandDefault: true }, banner)
  h.prisma.emailSignature.create = async () => { throw new Error('write failed') }
  await assert.rejects(h.service.saveSignature(member, { ...input, isBrandDefault: true }, banner), /write failed/)
  assert.equal(h.prisma.emailSignature.rows[0]?.isBrandDefault, true)
})

test('edit keeps the brand immutable, preserves a retained banner and rotates URL on replacement', async () => {
  const h = await setup()
  const created = await h.service.saveSignature(member, input, banner)
  assert.ok(created.ok)
  const id = created.signature.id
  const url = created.signature.bannerImageUrl
  assert.equal((await h.service.saveSignature(admin, { ...input, brandId: 'brand2' }, banner, id)).ok, false)
  const retained = await h.service.saveSignature(member, { ...input, name: 'Updated' }, undefined, id)
  assert.ok(retained.ok)
  assert.equal(retained.signature.bannerImageUrl, url)
  const replaced = await h.service.saveSignature(member, input, banner, id)
  assert.ok(replaced.ok)
  assert.notEqual(replaced.signature.bannerImageUrl, url)
  assert.equal(h.prisma.emailSignature.rows.length, 1)
})

test('revoked membership and archived brands block writes; deleting an archived default remains safe', async () => {
  const h = await setup()
  const created = await h.service.saveSignature(member, { ...input, isBrandDefault: true }, banner)
  assert.ok(created.ok)
  await h.prisma.brandMembership.deleteMany({ where: { userId: member.userId } })
  assert.equal((await h.service.saveSignature(member, input, banner, created.signature.id)).ok, false)
  assert.equal((await h.service.deleteSignature(member, created.signature.id)).ok, false)
  await h.prisma.brand.update({ where: { id: 'brand1' }, data: { status: 'ARCHIVED' } })
  assert.equal((await h.service.saveSignature(admin, input, banner, created.signature.id)).ok, false)
  assert.equal((await h.service.deleteSignature(admin, created.signature.id)).ok, true)
  assert.equal(h.prisma.emailSignature.rows.length, 0)
  assert.equal(h.provider.calls.length, 0)
})

test('new signature requires a banner and nonexistent ids cannot be edited or deleted', async () => {
  const h = await setup()
  assert.equal((await h.service.saveSignature(member, input)).ok, false)
  assert.equal((await h.service.saveSignature(member, input, banner, 'missing')).ok, false)
  assert.equal((await h.service.deleteSignature(member, 'missing')).ok, false)
})
