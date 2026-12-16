import test from 'node:test'
import assert from 'node:assert/strict'
import { Role } from '@prisma/client'
import { connect, disconnect, id, sanitize } from './helpers'
import { createTenant } from './fixtures'
import { prisma } from '@/lib/db/client'
import { assertDatabaseOperationsEnabled } from '@/lib/safety/controls'
import { createTemplate, updateTemplate, getTemplatesPage } from '@/lib/db/templates'
import { saveSignature, deleteSignature } from '@/lib/server/signatures'
import { signatureSchema } from '@/lib/templates/signatureValidation'
import type { Actor } from '@/lib/server/authz'

test('real database: template signature modes, tenant constraints, deactivation, deletion and legacy defaults', async () => {
  assertDatabaseOperationsEnabled()
  const owner = connect('MIGRATION_DATABASE_URL')
  const workspaceIds = [id('ws_template_signature_a'), id('ws_template_signature_b')]
  try {
    const a = await createTenant(owner, 'template_signature_a')
    const b = await createTenant(owner, 'template_signature_b')
    const actor: Actor = { userId: a.memberId, workspaceId: a.workspaceId, role: Role.USER, isAdmin: false, name: 'Fixture', email: 'fixture@example.invalid' }
    const admin: Actor = { ...actor, userId: a.adminId, role: Role.ADMIN, isAdmin: true }
    const otherAdmin: Actor = { ...admin, userId: b.adminId, workspaceId: b.workspaceId }
    const banner = { bytes: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'), mimeType: 'image/png' }
    const sigBase = signatureSchema.parse({ brandId: '11111111-1111-4111-8111-111111111111', name: 'Phase 2 fixture' })
    const signature = await saveSignature(admin, { ...sigBase, brandId: a.brandAId, isBrandDefault: true }, banner)
    const otherBrand = await saveSignature(admin, { ...sigBase, brandId: a.brandBId }, banner)
    const otherTenant = await saveSignature(otherAdmin, { ...sigBase, brandId: b.brandAId }, banner)
    assert.ok(signature.ok && otherBrand.ok && otherTenant.ok)
    const base = { workspaceId: a.workspaceId, brandId: a.brandAId, ownerId: a.memberId, name: 'Template fixture', subject: 'Subject', body: 'Body only', variables: [] }

    // Database default, independent of application defaults, protects older clients.
    const legacy = await owner.emailTemplate.create({ data: base })
    assert.equal(legacy.signatureMode, 'NONE')
    assert.equal(legacy.signatureId, null)
    const none = await createTemplate(base)
    const dynamic = await createTemplate({ ...base, signatureMode: 'BRAND_DEFAULT' })
    const specific = await createTemplate({ ...base, signatureMode: 'SPECIFIC', signatureId: signature.signature.id })
    assert.ok(none && dynamic && specific)
    assert.equal(dynamic.signatureId, null)
    assert.equal(specific.body, 'Body only')
    assert.equal(specific.signatureId, signature.signature.id)
    const list = await getTemplatesPage(a.workspaceId, 0, 20, [a.brandAId], a.memberId)
    assert.ok(list)
    assert.equal(JSON.stringify(list).includes('bannerImageData'), false)

    // Server-side refusal for cross-brand and cross-tenant assignments.
    for (const wrongId of [otherBrand.signature.id, otherTenant.signature.id]) {
      await assert.rejects(createTemplate({ ...base, signatureMode: 'SPECIFIC', signatureId: wrongId }), error => (error as { status?: number }).status === 404)
      await assert.rejects(updateTemplate(none.id, { signatureMode: 'SPECIFIC', signatureId: wrongId }, actor), error => (error as { status?: number }).status === 404)
      // The composite FK independently enforces the same tenant/brand invariant.
      await assert.rejects(owner.emailTemplate.update({ where: { id: none.id }, data: { signatureMode: 'SPECIFIC', signatureId: wrongId } }), error => (error as { code?: string }).code === 'P2003')
    }
    await assert.rejects(owner.emailTemplate.update({ where: { id: none.id }, data: { signatureMode: 'SPECIFIC', signatureId: null } }))
    await assert.rejects(owner.emailTemplate.update({ where: { id: none.id }, data: { signatureMode: 'BRAND_DEFAULT', signatureId: signature.signature.id } }))
    await assert.rejects(owner.emailSignature.delete({ where: { id: signature.signature.id } }), error => (error as { code?: string }).code === 'P2003')
    const blocked = await deleteSignature(admin, signature.signature.id)
    assert.ok(!blocked.ok)
    assert.equal(blocked.status, 409)

    // Changing the default does not pin or mutate a BRAND_DEFAULT template.
    const newDefault = await saveSignature(admin, { ...sigBase, brandId: a.brandAId, isBrandDefault: true }, banner)
    assert.ok(newDefault.ok)
    assert.equal((await owner.emailTemplate.findUniqueOrThrow({ where: { id: dynamic.id } })).signatureId, null)
    assert.equal((await deleteSignature(admin, newDefault.signature.id)).ok, true)

    assert.ok((await saveSignature(admin, { ...sigBase, brandId: a.brandAId, isActive: false }, undefined, signature.signature.id)).ok)
    await assert.rejects(createTemplate({ ...base, signatureMode: 'SPECIFIC', signatureId: signature.signature.id }), error => (error as { status?: number }).status === 404)
    const copyOnly = await updateTemplate(specific.id, { body: 'Edited copy only' }, actor)
    assert.equal(copyOnly?.signatureMode, 'SPECIFIC')
    assert.equal(copyOnly?.signatureId, signature.signature.id)
    assert.equal(copyOnly?.body, 'Edited copy only')
    assert.ok((await saveSignature(admin, { ...sigBase, brandId: a.brandAId }, undefined, signature.signature.id)).ok)
    for (const config of [
      { signatureMode: 'NONE' as const, signatureId: null },
      { signatureMode: 'BRAND_DEFAULT' as const, signatureId: null },
      { signatureMode: 'SPECIFIC' as const, signatureId: signature.signature.id },
    ]) {
      const updated = await updateTemplate(specific.id, config, actor)
      assert.equal(updated?.signatureMode, config.signatureMode)
      assert.equal(updated?.signatureId, config.signatureId)
    }
    const colleague = await createTemplate({ ...base, ownerId: a.adminId })
    assert.ok(colleague)
    assert.equal(await updateTemplate(colleague.id, { signatureMode: 'SPECIFIC', signatureId: signature.signature.id }, actor), null)
    assert.equal(await updateTemplate(specific.id, { signatureMode: 'NONE' }, otherAdmin), null)
    await owner.brandMembership.deleteMany({ where: { workspaceId: a.workspaceId, userId: a.memberId } })
    assert.equal(await updateTemplate(specific.id, { signatureMode: 'NONE' }, actor), null)
    assert.equal(await createTemplate({ ...base, signatureMode: 'SPECIFIC', signatureId: signature.signature.id }), null)

    await updateTemplate(specific.id, { signatureMode: 'NONE' }, admin)
    assert.equal((await deleteSignature(admin, signature.signature.id)).ok, true)
    assert.equal((await owner.emailTemplate.findUniqueOrThrow({ where: { id: dynamic.id } })).signatureMode, 'BRAND_DEFAULT')
    assert.equal((await owner.emailTemplate.findUniqueOrThrow({ where: { id: specific.id } })).signatureId, null)
  } catch (error) {
    throw new Error(sanitize(error))
  } finally {
    try {
      await owner.emailTemplate.deleteMany({ where: { workspaceId: { in: workspaceIds } } })
      await owner.emailSignature.deleteMany({ where: { workspaceId: { in: workspaceIds } } })
      await owner.workspace.deleteMany({ where: { id: { in: workspaceIds } } })
      assert.equal(await owner.workspace.count({ where: { id: { in: workspaceIds } } }), 0)
    } catch (error) { throw new Error(`Fixture cleanup failed: ${sanitize(error)}`) }
    finally { await disconnect(owner); await prisma.$disconnect() }
  }
})
