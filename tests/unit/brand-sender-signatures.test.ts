/**
 * Phase 2b: signatures resolved from the brand and sender, not the template.
 *
 * The send path is the reason these columns exist, so most of this exercises
 * `resolveSignatureForSend` and the value it freezes onto `EmailLog`. Nothing
 * here asserts anything about the message body: Phase 3 renders the signature,
 * and until then a resolved id must change the log and nothing else.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHarness, seedBasics, type Harness } from './helpers/service-harness'

const SIG = {
  brandDefault: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  senderPick: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  inactive: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  otherBrand: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
}

async function setup() {
  const h = createHarness()
  await seedBasics(h.prisma)
  await h.prisma.brand.create({ data: { id: 'brand2', workspaceId: 'ws1', name: 'Second', slug: 'second' } })
  const signature = (id: string, brandId: string, isActive = true) => h.prisma.emailSignature.create({
    data: {
      id, brandId, workspaceId: 'ws1', name: id, isActive, isBrandDefault: false,
      bannerToken: id, bannerMimeType: 'image/png',
      bannerImageData: Buffer.from('banner bytes'),
      bannerImageUrl: `https://example.invalid/${id}`,
    },
  })
  await signature(SIG.brandDefault, 'brand1')
  await signature(SIG.senderPick, 'brand1')
  await signature(SIG.inactive, 'brand1', false)
  await signature(SIG.otherBrand, 'brand2')
  return h
}

function resolver(h: Harness) {
  const resolution = h.load<typeof import('@/lib/server/signatureResolution')>('lib/server/signatureResolution.js')
  return (senderAccountId = 'snd1', brandId = 'brand1') =>
    resolution.resolveSignatureForSend({ senderAccountId, workspaceId: 'ws1', brandId })
}

test('nothing configured resolves to no signature', async () => {
  const h = await setup()
  assert.equal(await resolver(h)(), null)
})

test('the brand default applies to a sender that has none of its own', async () => {
  const h = await setup()
  await h.prisma.brand.update({ where: { id: 'brand1' }, data: { defaultSignatureId: SIG.brandDefault } })
  assert.equal(await resolver(h)(), SIG.brandDefault)
})

test('a sender selection overrides the brand default', async () => {
  const h = await setup()
  await h.prisma.brand.update({ where: { id: 'brand1' }, data: { defaultSignatureId: SIG.brandDefault } })
  await h.prisma.senderAccount.update({ where: { id: 'snd1' }, data: { signatureId: SIG.senderPick } })
  assert.equal(await resolver(h)(), SIG.senderPick)
})

test('clearing the sender selection returns it to the brand default', async () => {
  const h = await setup()
  await h.prisma.brand.update({ where: { id: 'brand1' }, data: { defaultSignatureId: SIG.brandDefault } })
  await h.prisma.senderAccount.update({ where: { id: 'snd1' }, data: { signatureId: SIG.senderPick } })
  await h.prisma.senderAccount.update({ where: { id: 'snd1' }, data: { signatureId: null } })
  assert.equal(await resolver(h)(), SIG.brandDefault)
})

test('a deactivated selection sends nothing rather than falling back', async () => {
  const h = await setup()
  // The sender pinned one signature and the brand defaults to another. When the
  // pinned one is withdrawn, substituting the brand's would put a different
  // visual identity on the message without anyone asking for it.
  await h.prisma.brand.update({ where: { id: 'brand1' }, data: { defaultSignatureId: SIG.brandDefault } })
  await h.prisma.senderAccount.update({ where: { id: 'snd1' }, data: { signatureId: SIG.inactive } })
  assert.equal(await resolver(h)(), null)

  // The same rule for a brand default that is deactivated.
  await h.prisma.senderAccount.update({ where: { id: 'snd1' }, data: { signatureId: null } })
  await h.prisma.brand.update({ where: { id: 'brand1' }, data: { defaultSignatureId: SIG.inactive } })
  assert.equal(await resolver(h)(), null)
})

test('a signature from another brand or workspace never resolves', async () => {
  const h = await setup()
  // The composite foreign keys make these unwritable in PostgreSQL; the fake
  // database has no such constraint, so this pins the behaviour of the query
  // itself rather than relying on the schema alone.
  await h.prisma.brand.update({ where: { id: 'brand1' }, data: { defaultSignatureId: SIG.otherBrand } })
  assert.equal(await resolver(h)(), null)

  await h.prisma.brand.update({ where: { id: 'brand1' }, data: { defaultSignatureId: SIG.brandDefault } })
  const resolve = resolver(h)
  assert.equal(await resolve('snd1', 'brand2'), null)
})

test('describeSignatureResolution names where the choice came from', async () => {
  const h = await setup()
  const resolution = h.load<typeof import('@/lib/server/signatureResolution')>('lib/server/signatureResolution.js')
  const describe = () => resolution.describeSignatureResolution({ senderAccountId: 'snd1', workspaceId: 'ws1', brandId: 'brand1' })

  assert.deepEqual(await describe(), { signatureId: null, source: 'NONE' })

  await h.prisma.brand.update({ where: { id: 'brand1' }, data: { defaultSignatureId: SIG.brandDefault } })
  assert.deepEqual(await describe(), { signatureId: SIG.brandDefault, source: 'BRAND_DEFAULT' })

  await h.prisma.senderAccount.update({ where: { id: 'snd1' }, data: { signatureId: SIG.senderPick } })
  assert.deepEqual(await describe(), { signatureId: SIG.senderPick, source: 'SENDER' })

  // An unusable selection reports NONE, not a source it did not actually use.
  await h.prisma.senderAccount.update({ where: { id: 'snd1' }, data: { signatureId: SIG.inactive } })
  assert.deepEqual(await describe(), { signatureId: null, source: 'NONE' })
})

test('a sender cannot be pointed at a signature outside its own brand', async () => {
  const h = await setup()
  const db = h.load<typeof import('@/lib/db/senderAccounts')>('lib/db/senderAccounts.js')

  await assert.rejects(
    () => db.updateSenderAccount('snd1', { signatureId: SIG.otherBrand }),
    (error: Error) => error.name === 'SenderSignatureError',
  )
  await assert.rejects(
    () => db.updateSenderAccount('snd1', { signatureId: SIG.inactive }),
    (error: Error) => error.name === 'SenderSignatureError',
  )

  const saved = await db.updateSenderAccount('snd1', { signatureId: SIG.senderPick })
  assert.equal(saved?.signatureId, SIG.senderPick)
  const cleared = await db.updateSenderAccount('snd1', { signatureId: null })
  assert.equal(cleared?.signatureId, null)
})

test('a brand default must be an active signature of that same brand', async () => {
  const h = await setup()
  const db = h.load<typeof import('@/lib/db/brands')>('lib/db/brands.js')

  assert.deepEqual(
    await db.setBrandDefaultSignature('brand1', 'ws1', SIG.otherBrand),
    { ok: false, reason: 'SIGNATURE_NOT_FOUND' },
  )
  assert.deepEqual(
    await db.setBrandDefaultSignature('brand1', 'ws1', SIG.inactive),
    { ok: false, reason: 'SIGNATURE_NOT_FOUND' },
  )
  // A brand from another tenant is not confirmed to exist.
  assert.deepEqual(
    await db.setBrandDefaultSignature('brand1', 'ws-other', SIG.brandDefault),
    { ok: false, reason: 'BRAND_NOT_FOUND' },
  )

  assert.deepEqual(await db.setBrandDefaultSignature('brand1', 'ws1', SIG.brandDefault), { ok: true })
  assert.equal(
    (await h.prisma.brand.findUnique({ where: { id: 'brand1' } }))?.defaultSignatureId,
    SIG.brandDefault,
  )
  assert.deepEqual(await db.setBrandDefaultSignature('brand1', 'ws1', null), { ok: true })
  assert.equal((await h.prisma.brand.findUnique({ where: { id: 'brand1' } }))?.defaultSignatureId, null)
})

test('a signature still referenced by a brand or sender cannot be deleted', async () => {
  const h = await setup()
  const signatures = h.load<typeof import('@/lib/server/signatures')>('lib/server/signatures.js')
  const actor = { userId: 'admin1', workspaceId: 'ws1', role: 'ADMIN' as const, isAdmin: true, name: 'Ada', email: 'ada@example.com' }

  await h.prisma.brand.update({ where: { id: 'brand1' }, data: { defaultSignatureId: SIG.brandDefault } })
  const asDefault = await signatures.deleteSignature(actor, SIG.brandDefault)
  assert.equal(asDefault.ok, false)
  assert.equal('status' in asDefault && asDefault.status, 409)

  await h.prisma.senderAccount.update({ where: { id: 'snd1' }, data: { signatureId: SIG.senderPick } })
  const asSender = await signatures.deleteSignature(actor, SIG.senderPick)
  assert.equal(asSender.ok, false)
  assert.equal('status' in asSender && asSender.status, 409)

  // Clearing both references makes deletion possible again.
  await h.prisma.brand.update({ where: { id: 'brand1' }, data: { defaultSignatureId: null } })
  assert.equal((await signatures.deleteSignature(actor, SIG.brandDefault)).ok, true)
})
