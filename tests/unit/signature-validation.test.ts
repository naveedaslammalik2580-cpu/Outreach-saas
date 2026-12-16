/**
 * Zod schema for hotspots, plus the host allowlist per social network.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { signatureSchema, hotspotsSchema, isValidSocialUrl } from '@/lib/templates/signatureValidation'

const validBase = {
  brandId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  name: 'Main',
  bannerAltText: '',
  showSocialLinks: true,
  isBrandDefault: false,
  isActive: true,
}

test('signatureSchema accepts hotspots and youtubeUrl', () => {
  const parsed = signatureSchema.safeParse({
    ...validBase,
    youtubeUrl: 'https://youtube.com/@brand',
    hotspots: [{ id: 'h1', kind: 'facebook', x: 10, y: 10, w: 30, h: 30 }],
  })
  assert.equal(parsed.success, true)
})

test('two hotspots of the same kind are rejected', () => {
  const parsed = hotspotsSchema.safeParse([
    { id: 'a', kind: 'facebook', x: 0, y: 0, w: 30, h: 30 },
    { id: 'b', kind: 'facebook', x: 100, y: 100, w: 30, h: 30 },
  ])
  assert.equal(parsed.success, false)
})

test('overlapping hotspots are rejected', () => {
  const parsed = hotspotsSchema.safeParse([
    { id: 'a', kind: 'facebook', x: 0, y: 0, w: 40, h: 40 },
    { id: 'b', kind: 'instagram', x: 20, y: 20, w: 40, h: 40 },
  ])
  assert.equal(parsed.success, false)
})

test('a hotspot smaller than 8x8 is rejected', () => {
  const parsed = hotspotsSchema.safeParse([{ id: 'a', kind: 'x', x: 0, y: 0, w: 4, h: 4 }])
  assert.equal(parsed.success, false)
})

test('host allowlists', () => {
  assert.ok(isValidSocialUrl('facebook', 'https://facebook.com/brand'))
  assert.ok(isValidSocialUrl('facebook', 'https://www.facebook.com/brand'))
  assert.ok(isValidSocialUrl('facebook', 'https://m.facebook.com/brand'))
  assert.ok(isValidSocialUrl('facebook', 'https://fb.com/brand'))
  assert.ok(!isValidSocialUrl('facebook', 'https://faceb00k.com/brand'))
  assert.ok(!isValidSocialUrl('facebook', 'https://facebook.evil.com/brand'))
  assert.ok(isValidSocialUrl('x', 'https://twitter.com/brand'))
  assert.ok(isValidSocialUrl('x', 'https://x.com/brand'))
  assert.ok(isValidSocialUrl('youtube', 'https://youtu.be/xyz'))
  assert.ok(!isValidSocialUrl('facebook', 'http://facebook.com/brand'), 'http rejected')
  assert.ok(!isValidSocialUrl('linkedin', 'javascript:alert(1)'))
  assert.ok(!isValidSocialUrl('linkedin', 'data:text/html,<script>'))
})

test('website hotspot allows any https host', () => {
  assert.ok(isValidSocialUrl('website', 'https://tetramagnet.com'))
  assert.ok(isValidSocialUrl('website', 'https://a.b.c.d.example'))
  assert.ok(!isValidSocialUrl('website', 'http://tetramagnet.com'))
})
