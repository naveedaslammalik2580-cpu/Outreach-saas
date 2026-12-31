/**
 * Real-database checks for Phase A:
 *   - SignatureAsset carries the same RLS + grant posture as EmailSignature.
 *   - The public asset route reads a valid token as outreach_app under RLS,
 *     and returns 404 for an unknown or malformed token.
 *   - `saveSignature` writes assets under the runtime role, an edit writes a
 *     new version, and version N-1's rows survive a subsequent delete.
 *
 * Only fires when `assertDatabaseOperationsEnabled` is on (same guard the
 * other Phase 8B suites use). Every row this suite creates is prefixed with
 * the run id from `tests/db/helpers.ts`, so cleanup targets exactly its own
 * tenants and cannot touch anything real.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'
import { Role } from '@prisma/client'
import sharp from 'sharp'
import { connect, disconnect, id, sanitize } from './helpers'
import { createTenant } from './fixtures'
import { prisma } from '@/lib/db/client'
import { assertDatabaseOperationsEnabled } from '@/lib/safety/controls'
import { saveSignature, deleteSignature } from '@/lib/server/signatures'
import { signatureSchema, type Hotspot } from '@/lib/templates/signatureValidation'
import { GET as getAsset } from '@/app/api/signature-assets/[token]/route'
import type { Actor } from '@/lib/server/authz'

const HOTSPOTS: Hotspot[] = [
  { id: 'h_fb', kind: 'facebook',  x: 200, y: 160, w: 64, h: 64, source: 'manual' },
  { id: 'h_ig', kind: 'instagram', x: 320, y: 160, w: 64, h: 64, source: 'manual' },
]

async function bannerBytes(): Promise<Buffer> {
  // Small opaque JPEG the slicer can handle without upscaling — 1200x400 keeps
  // the piece scale on 2x and matches the constants in signatureSlicer.
  return sharp({ create: { width: 1200, height: 400, channels: 3, background: { r: 240, g: 240, b: 240 } } }).jpeg().toBuffer()
}

test('real database: SignatureAsset RLS, grants, versioning, and public asset route', async () => {
  assertDatabaseOperationsEnabled()
  const owner = connect('MIGRATION_DATABASE_URL')
  const workspaceIds = [id('ws_asset_a')]
  try {
    const a = await createTenant(owner, 'asset_a')
    const member: Actor = { userId: a.memberId, workspaceId: a.workspaceId, role: Role.USER, isAdmin: false, name: 'Fixture', email: 'fixture@example.invalid' }
    const bytes = await bannerBytes()
    const base = { ...signatureSchema.parse({ brandId: '11111111-1111-4111-8111-111111111111', name: 'Asset fixture' }), brandId: a.brandAId }
    const withHotspots = {
      ...base,
      websiteUrl: 'https://tetramagnet.com',
      facebookUrl: 'https://facebook.com/tetramagnet',
      instagramUrl: 'https://instagram.com/tetramagnet',
      hotspots: HOTSPOTS,
    }

    // ── 1. save with hotspots → version 1 + assets ───────────────────────────
    const first = await saveSignature(member, withHotspots, { bytes, mimeType: 'image/jpeg' })
    assert.ok(first.ok)
    assert.ok(first.signature.renderVersion >= 1, 'renderVersion incremented')
    const v1Assets = await owner.signatureAsset.findMany({
      where: { signatureId: first.signature.id, version: first.signature.renderVersion },
      select: { token: true, mimeType: true, pieceIndex: true, width: true, height: true },
      orderBy: { pieceIndex: 'asc' },
    })
    assert.ok(v1Assets.length >= 2, 'at least two pieces (icon row + surroundings)')

    // ── 2. public asset route: valid token → 200; unknown → 404 ─────────────
    const validToken = v1Assets[0]!.token
    const request = new NextRequest('http://localhost/api/signature-assets/test')
    const image = await getAsset(request, { params: Promise.resolve({ token: validToken }) })
    assert.equal(image.status, 200, 'valid token returns 200')
    assert.equal(image.headers.get('content-type'), v1Assets[0]!.mimeType)
    assert.equal(image.headers.get('x-content-type-options'), 'nosniff')
    assert.match(image.headers.get('cache-control') ?? '', /immutable/)
    assert.ok((await image.arrayBuffer()).byteLength > 0)

    const stranger = await getAsset(request, { params: Promise.resolve({ token: '99999999-9999-4999-8999-999999999999' }) })
    assert.equal(stranger.status, 404, 'unknown token returns 404')
    assert.equal(stranger.headers.get('content-type'), null, 'no content-type leak on 404')

    const badShape = await getAsset(request, { params: Promise.resolve({ token: 'not-a-uuid' }) })
    assert.equal(badShape.status, 404, 'malformed token returns 404 without a query')

    // ── 3. edit → version N+1, N's assets survive ────────────────────────────
    const second = await saveSignature(member, { ...withHotspots, name: 'Asset fixture v2' }, { bytes, mimeType: 'image/jpeg' }, first.signature.id)
    assert.ok(second.ok)
    assert.equal(second.signature.renderVersion, first.signature.renderVersion + 1)
    const v1After = await owner.signatureAsset.count({ where: { signatureId: first.signature.id, version: first.signature.renderVersion } })
    assert.equal(v1After, v1Assets.length, 'previous version rows still exist')
    // Version N's public URL still resolves — this is what protects mail
    // already in inboxes.
    const stillLive = await getAsset(request, { params: Promise.resolve({ token: validToken }) })
    assert.equal(stillLive.status, 200)

    // ── 4. delete keeps the assets ───────────────────────────────────────────
    const removed = await deleteSignature(member, first.signature.id)
    assert.ok(removed.ok, 'delete succeeds despite existing assets')
    const orphaned = await owner.signatureAsset.count({ where: { signatureId: first.signature.id } })
    assert.ok(orphaned > 0, 'assets survive parent delete')
    const stillLiveAfterDelete = await getAsset(request, { params: Promise.resolve({ token: validToken }) })
    assert.equal(stillLiveAfterDelete.status, 200, 'public URL still serves after parent is deleted')

    // ── 5. RLS + grants match EmailSignature ─────────────────────────────────
    const security = await owner.$queryRaw<Array<{ rls: boolean; app: boolean; anon: boolean; authenticated: boolean; worker: boolean }>>`
      SELECT c.relrowsecurity AS rls,
        has_table_privilege('outreach_app', c.oid, 'SELECT,INSERT,UPDATE,DELETE') AS app,
        has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE') AS anon,
        has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE') AS authenticated,
        has_table_privilege('outreach_worker', c.oid, 'SELECT,INSERT,UPDATE,DELETE') AS worker
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = 'SignatureAsset'`
    assert.deepEqual(security, [{ rls: true, app: true, anon: false, authenticated: false, worker: false }])

    // ── 6. a separate outreach_app connection can also read by token ─────────
    //   Proves the RLS policy is `USING (true)` for outreach_app rather than
    //   relying on any workspace-scoped set_config; the public capability URL
    //   depends on this.
    const app = connect('DATABASE_URL')
    try {
      const proofRow = await app.signatureAsset.findUnique({ where: { token: validToken }, select: { mimeType: true } })
      assert.ok(proofRow, 'outreach_app reads SignatureAsset by token under RLS')
    } finally { await disconnect(app) }
  } catch (error) {
    throw new Error(sanitize(error))
  } finally {
    try {
      await owner.signatureAsset.deleteMany({ where: { workspaceId: { in: workspaceIds } } })
      await owner.emailSignature.deleteMany({ where: { workspaceId: { in: workspaceIds } } })
      await owner.workspace.deleteMany({ where: { id: { in: workspaceIds } } })
      assert.equal(await owner.workspace.count({ where: { id: { in: workspaceIds } } }), 0)
    } catch (error) { throw new Error(`Fixture cleanup failed: ${sanitize(error)}`) }
    finally { await disconnect(owner); await prisma.$disconnect() }
  }
})
