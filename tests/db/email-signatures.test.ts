import test from 'node:test'
import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'
import { Role } from '@prisma/client'
import { connect, disconnect, id, sanitize } from './helpers'
import { createTenant } from './fixtures'
import { prisma } from '@/lib/db/client'
import { assertDatabaseOperationsEnabled } from '@/lib/safety/controls'
import { saveSignature, deleteSignature, listSignatures } from '@/lib/server/signatures'
import { signatureSchema } from '@/lib/templates/signatureValidation'
import { GET as getBanner } from '@/app/api/signature-banners/[token]/route'
import type { Actor } from '@/lib/server/authz'

// Run only when explicitly authorized. Uses the existing capability value;
// unlike the older DB bootstrap, this suite never enables a disabled flag.
test('real database: signatures preserve isolation, concurrent defaults, image lifecycle and restricted grants', async () => {
  assertDatabaseOperationsEnabled()
  const owner = connect('MIGRATION_DATABASE_URL')
  const workspaceIds = [id('ws_signature_a'), id('ws_signature_b')]
  try {
    const a = await createTenant(owner, 'signature_a')
    const b = await createTenant(owner, 'signature_b')
    const member: Actor = { userId: a.memberId, workspaceId: a.workspaceId, role: Role.USER, isAdmin: false, name: 'Fixture', email: 'fixture@example.invalid' }
    const admin: Actor = { ...member, userId: a.adminId, role: Role.ADMIN, isAdmin: true }
    const base = { ...signatureSchema.parse({ brandId: '11111111-1111-4111-8111-111111111111', name: 'Signature fixture' }), brandId: a.brandAId }
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64')
    const banner = { bytes, mimeType: 'image/png' }

    assert.equal((await saveSignature(member, { ...base, brandId: a.brandBId }, banner)).ok, false)
    assert.equal((await saveSignature(admin, { ...base, brandId: b.brandAId }, banner)).ok, false)
    const created = await saveSignature(member, base, banner)
    assert.ok(created.ok)
    assert.deepEqual(await listSignatures(member, `http://localhost/api/signatures?brandId=${b.brandAId}`), [])
    const rows = await listSignatures(member, 'http://localhost/api/signatures')
    assert.equal(rows.length, 1)
    assert.equal('bannerImageData' in rows[0]!, false)

    const originalToken = created.signature.bannerImageUrl.split('/').pop()!
    const request = new NextRequest('http://localhost/api/signature-banners/test')
    const image = await getBanner(request, { params: Promise.resolve({ token: originalToken }) })
    assert.equal(image.status, 200)
    assert.equal(image.headers.get('content-type'), 'image/png')
    assert.equal(image.headers.get('x-content-type-options'), 'nosniff')
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), bytes)
    assert.equal((await getBanner(request, { params: Promise.resolve({ token: created.signature.id }) })).status, 404)

    // Three separate transactions contend for the same brand, including the
    // case where no existing default row can be locked.
    const defaults = await Promise.all([1, 2, 3].map(n => saveSignature(admin, { ...base, name: `Default ${n}`, isBrandDefault: true }, banner)))
    assert.ok(defaults.every(result => result.ok))
    assert.equal(await owner.emailSignature.count({ where: { workspaceId: a.workspaceId, isBrandDefault: true } }), 1)
    const defaultRow = await owner.emailSignature.findFirstOrThrow({ where: { workspaceId: a.workspaceId, isBrandDefault: true } })
    await assert.rejects(owner.emailSignature.update({ where: { id: created.signature.id }, data: { isBrandDefault: true } }), error => (error as { code?: string }).code === 'P2002')
    await assert.rejects(owner.emailSignature.update({ where: { id: created.signature.id }, data: { brandId: b.brandAId } }), error => (error as { code?: string }).code === 'P2003')

    const retained = await saveSignature(member, { ...base, isActive: false }, undefined, created.signature.id)
    assert.ok(retained.ok)
    assert.equal(retained.signature.bannerImageUrl, created.signature.bannerImageUrl)
    const replacement = await saveSignature(member, base, banner, created.signature.id)
    assert.ok(replacement.ok)
    assert.notEqual(replacement.signature.bannerImageUrl, created.signature.bannerImageUrl)
    assert.equal((await getBanner(request, { params: Promise.resolve({ token: originalToken }) })).status, 404)
    const replacementToken = replacement.signature.bannerImageUrl.split('/').pop()!

    await owner.brandMembership.deleteMany({ where: { workspaceId: a.workspaceId, userId: a.memberId } })
    assert.equal((await saveSignature(member, base, banner, created.signature.id)).ok, false)
    assert.equal((await deleteSignature(member, created.signature.id)).ok, false)
    await owner.brand.update({ where: { id: a.brandAId }, data: { status: 'ARCHIVED' } })
    assert.equal((await saveSignature(admin, base, banner, created.signature.id)).ok, false)
    assert.equal((await deleteSignature(admin, created.signature.id)).ok, true)
    assert.equal((await getBanner(request, { params: Promise.resolve({ token: replacementToken }) })).status, 404)
    assert.equal((await deleteSignature(admin, defaultRow.id)).ok, true)
    assert.equal(await owner.emailSignature.count({ where: { workspaceId: a.workspaceId, isBrandDefault: true } }), 0)

    const security = await owner.$queryRaw<Array<{ rls: boolean; app: boolean; anon: boolean; authenticated: boolean; worker: boolean }>>`
      SELECT c.relrowsecurity AS rls,
        has_table_privilege('outreach_app', c.oid, 'SELECT,INSERT,UPDATE,DELETE') AS app,
        has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE') AS anon,
        has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE') AS authenticated,
        has_table_privilege('outreach_worker', c.oid, 'SELECT,INSERT,UPDATE,DELETE') AS worker
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = 'EmailSignature'`
    assert.deepEqual(security, [{ rls: true, app: true, anon: false, authenticated: false, worker: false }])
  } catch (error) {
    throw new Error(sanitize(error))
  } finally {
    // Only this run's fixture tenants; real workspace data is never touched.
    try {
      await owner.emailSignature.deleteMany({ where: { workspaceId: { in: workspaceIds } } })
      await owner.workspace.deleteMany({ where: { id: { in: workspaceIds } } })
      assert.equal(await owner.workspace.count({ where: { id: { in: workspaceIds } } }), 0)
    } catch (error) { throw new Error(`Fixture cleanup failed: ${sanitize(error)}`) }
    finally { await disconnect(owner); await prisma.$disconnect() }
  }
})
