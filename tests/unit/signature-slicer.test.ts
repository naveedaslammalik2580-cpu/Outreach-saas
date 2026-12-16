/**
 * XY-cut slicer: geometry rules, hotspot-to-piece mapping, encoding limits.
 *
 * All input images are synthesised in-memory with sharp so no fixtures live in
 * the repo. The banners are deliberately small and simple: the test isn't
 * proving quality, it's proving that pieces tile the image exactly and every
 * hotspot maps to one piece.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { sliceBanner, SliceError } from '@/lib/server/signatureSlicer'
import type { Hotspot } from '@/lib/templates/signatureValidation'

async function solid(width: number, height: number, colour: { r: number; g: number; b: number; alpha?: number } = { r: 250, g: 250, b: 250 }, format: 'png' | 'jpeg' = 'jpeg') {
  const image = sharp({ create: { width, height, channels: colour.alpha != null ? 4 : 3, background: colour } })
  return format === 'png'
    ? { bytes: await image.png().toBuffer(), mimeType: 'image/png' as const }
    : { bytes: await image.jpeg().toBuffer(), mimeType: 'image/jpeg' as const }
}

const hotspot = (id: string, kind: Hotspot['kind'], x: number, y: number, w: number, h: number): Hotspot =>
  ({ id, kind, x, y, w, h, source: 'manual' })

test('a banner with one icon in the corner slices into strips that tile the image', async () => {
  const banner = await solid(1200, 400)
  const hotspots = [hotspot('l', 'logo', 40, 40, 200, 200)]
  const { manifest, pieces } = await sliceBanner({ ...banner, hotspots })
  // Every hotspot must be represented once.
  const logo = pieces.find(p => p.hotspotKind === 'logo')
  assert.ok(logo, 'a logo piece is emitted')
  // Areas sum to the whole image, and no piece extends past it.
  const totalArea = pieces.reduce((sum, p) => sum + p.imageWidth * p.imageHeight, 0)
  assert.equal(totalArea, manifest.topImageWidth * manifest.topImageHeight, 'pieces tile the image exactly')
  for (const p of pieces) {
    assert.ok(p.imageWidth > 0 && p.imageHeight > 0, 'no zero-area pieces')
    assert.equal(p.imageWidth % 2, 0, 'width is even (1x integer)')
    assert.equal(p.imageHeight % 2, 0, 'height is even (1x integer)')
  }
})

test('a row of five icons slices into per-icon pieces (plus surrounding strips)', async () => {
  const banner = await solid(1200, 400)
  const hotspots = [
    hotspot('a', 'facebook', 200, 160, 64, 64),
    hotspot('b', 'instagram', 320, 160, 64, 64),
    hotspot('c', 'x', 440, 160, 64, 64),
    hotspot('d', 'linkedin', 560, 160, 64, 64),
    hotspot('e', 'youtube', 680, 160, 64, 64),
  ]
  const { pieces } = await sliceBanner({ ...banner, hotspots })
  const kinds = pieces.filter(p => p.hotspotKind).map(p => p.hotspotKind).sort()
  assert.deepEqual(kinds, ['facebook', 'instagram', 'linkedin', 'x', 'youtube'])
  // The row above and below produce full-width strips, so the piece count
  // stays modest.
  assert.ok(pieces.length <= 14, `expected a lean partition, got ${pieces.length}`)
})

test('hotspots that cannot be guillotine-partitioned are rejected with a specific message', async () => {
  const banner = await solid(1200, 1200)
  // Pinwheel around an empty centre. No single axis-aligned cut splits the
  // set: every candidate x line runs through the interior of one of the two
  // wide hotspots, every candidate y line through one of the two tall.
  const pinwheel = [
    hotspot('a', 'logo',     0,   0, 800, 400),  // top wide
    hotspot('b', 'website',  800, 0, 400, 800),  // right tall
    hotspot('c', 'facebook', 400, 800, 800, 400), // bottom wide
    hotspot('d', 'linkedin', 0,   400, 400, 800), // left tall
  ]
  await assert.rejects(sliceBanner({ ...banner, hotspots: pinwheel }), (err: unknown) => {
    assert.ok(err instanceof SliceError)
    assert.match((err as SliceError).message, /could not be sliced|straight cut/i)
    return true
  })
})

test('a hotspot that reaches past the image is rejected before slicing', async () => {
  const banner = await solid(1200, 400)
  const hotspots = [hotspot('l', 'logo', 1100, 200, 300, 300)]
  await assert.rejects(sliceBanner({ ...banner, hotspots }), (err: unknown) => {
    return err instanceof SliceError && /outside the banner/i.test((err as SliceError).message)
  })
})

test('a source with alpha encodes to PNG; otherwise JPEG', async () => {
  const opaque = await solid(1200, 200, { r: 200, g: 200, b: 200 }, 'jpeg')
  const alpha = await solid(1200, 200, { r: 200, g: 200, b: 200, alpha: 0.5 }, 'png')
  const jpegResult = await sliceBanner({ ...opaque, hotspots: [] })
  const pngResult = await sliceBanner({ ...alpha, hotspots: [] })
  assert.equal(jpegResult.pieces[0]!.mimeType, 'image/jpeg')
  assert.equal(pngResult.pieces[0]!.mimeType, 'image/png')
})

test('no hotspots produces one leaf covering the whole banner', async () => {
  const banner = await solid(1200, 300)
  const { manifest, pieces } = await sliceBanner({ ...banner, hotspots: [] })
  assert.equal(pieces.length, 1)
  assert.equal(manifest.tree.kind, 'leaf')
  assert.equal(manifest.topDisplayWidth, 600)
})

test('a small source (under the 2x threshold) renders at 1x with display width equal to the image width', async () => {
  const banner = await solid(400, 100)
  const { manifest } = await sliceBanner({ ...banner, hotspots: [] })
  assert.equal(manifest.topDisplayWidth, 400)
  assert.equal(manifest.topImageWidth, 400)
})

test('pieces are hashed and byteSize matches the buffer', async () => {
  const banner = await solid(1200, 200)
  const { pieces } = await sliceBanner({ ...banner, hotspots: [] })
  for (const p of pieces) {
    assert.match(p.sha256, /^[0-9a-f]{64}$/)
    assert.equal(p.byteSize, p.bytes.length)
  }
})
