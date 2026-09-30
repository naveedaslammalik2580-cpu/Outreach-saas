/**
 * Hotspot rendering — Phase A. Runs on synthetic manifests so nothing depends
 * on sharp here (the slicer's own tests cover the encode path). We assert:
 *   - only hotspot pieces are wrapped in <a>
 *   - widths at every table level sum to the parent's width
 *   - the whole-banner link and text-links row are suppressed
 *   - decorative pieces get alt=""; the main visual gets bannerAltText
 *   - HTML escaping still applies
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { renderSignatureHtml, renderSignatureText, type SignatureForRender } from '@/lib/email/signatureRenderer'
import type { LayoutManifest } from '@/lib/server/signatureSlicer'

process.env.NEXT_PUBLIC_APP_URL ??= 'https://app.tetramagnet.com'

// Icon row layout: [headline (600x100)] on top, then a row of
// [space | facebook | instagram | space] (each 150 wide, 60 tall).
const manifest: LayoutManifest = {
  version: 1,
  topDisplayWidth: 600,
  topImageWidth: 1200,
  topImageHeight: 320,
  totalByteSize: 40000,
  pieces: [] as unknown as LayoutManifest['pieces'], // rendering ignores this
  tree: {
    kind: 'split', axis: 'horizontal', displayWidth: 600, displayHeight: 160, imageWidth: 1200, imageHeight: 320,
    children: [
      {
        kind: 'leaf', pieceIndex: 0, hotspotKind: null, hotspotId: null,
        displayWidth: 600, displayHeight: 100, imageWidth: 1200, imageHeight: 200,
      },
      {
        kind: 'split', axis: 'vertical', displayWidth: 600, displayHeight: 60, imageWidth: 1200, imageHeight: 120,
        children: [
          { kind: 'leaf', pieceIndex: 1, hotspotKind: null, hotspotId: null, displayWidth: 150, displayHeight: 60, imageWidth: 300, imageHeight: 120 },
          { kind: 'leaf', pieceIndex: 2, hotspotKind: 'facebook', hotspotId: 'fb', displayWidth: 150, displayHeight: 60, imageWidth: 300, imageHeight: 120 },
          { kind: 'leaf', pieceIndex: 3, hotspotKind: 'instagram', hotspotId: 'ig', displayWidth: 150, displayHeight: 60, imageWidth: 300, imageHeight: 120 },
          { kind: 'leaf', pieceIndex: 4, hotspotKind: null, hotspotId: null, displayWidth: 150, displayHeight: 60, imageWidth: 300, imageHeight: 120 },
        ],
      },
    ],
  },
}

const base: SignatureForRender = {
  bannerToken: 'not-used-in-hotspot-mode',
  bannerAltText: 'Tetramagnet header',
  bannerLink: 'https://tetramagnet.com/should-be-ignored',
  websiteUrl: 'https://tetramagnet.com',
  facebookUrl: 'https://facebook.com/tetramagnet',
  instagramUrl: 'https://instagram.com/tetramagnet',
  showSocialLinks: true, // deliberately on, to prove it's suppressed
  brandName: 'Tetramagnet',
  layoutManifest: manifest,
  assetTokens: [
    '11111111-1111-4111-8111-111111111111',
    '22222222-2222-4222-8222-222222222222',
    '33333333-3333-4333-8333-333333333333',
    '44444444-4444-4444-8444-444444444444',
    '55555555-5555-4555-8555-555555555555',
  ],
}

test('only hotspot pieces (with valid links) are wrapped in <a>', () => {
  const html = renderSignatureHtml(base)
  const anchors = html.match(/<a\b[^>]*>/g) ?? []
  // Two hotspots have links; the three non-hotspot leaves must not be wrapped.
  assert.equal(anchors.length, 2, 'exactly the two hotspot links')
  assert.match(html, /href="https:\/\/facebook\.com\/tetramagnet"/)
  assert.match(html, /href="https:\/\/instagram\.com\/tetramagnet"/)
  // The whole-banner link is ignored.
  assert.doesNotMatch(html, /should-be-ignored/)
})

test('the text-links row is suppressed in hotspot mode', () => {
  const html = renderSignatureHtml(base)
  assert.doesNotMatch(html, />Website<\/a>/, 'no text Website link')
  assert.doesNotMatch(html, />LinkedIn<\/a>/, 'no text LinkedIn link')
})

test('widths sum to the parent at every level', () => {
  const html = renderSignatureHtml(base)
  // Outer table declares width=600. The horizontal split's two rows are cells
  // of width=600. The nested vertical split has four cells of width=150 →
  // 4*150=600.
  assert.match(html, /<table[^>]+width="600"/)
  // Count td cells (not img elements) with width=150. In the icon row there
  // are 4 such cells; each also contains an <img width="150">, but images
  // aren't table cells.
  const tdW150 = (html.match(/<td\b[^>]*width="150"/g) ?? []).length
  assert.equal(tdW150, 4)
  // The nested inner table declares width=600 to match the parent cell.
  const tables600 = (html.match(/<table\b[^>]*width="600"/g) ?? []).length
  assert.ok(tables600 >= 2, `outer and nested tables both width=600, got ${tables600}`)
})

test('alt text: hotspots get network name; main visual gets banner alt; decorations empty', () => {
  const html = renderSignatureHtml(base)
  assert.match(html, /alt="Tetramagnet header"/, 'headline is the main visual')
  assert.match(html, /alt="Facebook"/)
  assert.match(html, /alt="Instagram"/)
  // The two side-decorations under the icon row have alt="".
  const emptyAlts = (html.match(/alt=""/g) ?? []).length
  assert.ok(emptyAlts >= 2, `expected 2+ empty-alt pieces, got ${emptyAlts}`)
})

test('images point at signature-assets, never signature-banners in hotspot mode', () => {
  const html = renderSignatureHtml(base)
  assert.match(html, /\/api\/signature-assets\//)
  assert.doesNotMatch(html, /\/api\/signature-banners\//, 'the whole-banner endpoint is not used')
  // No data: or cid: in produced markup.
  assert.doesNotMatch(html, /src="data:/)
  assert.doesNotMatch(html, /src="cid:/)
  assert.doesNotMatch(html, /\.svg/)
})

test('a hotspot with an empty link renders as a non-linked piece', () => {
  const html = renderSignatureHtml({ ...base, facebookUrl: null })
  const anchors = html.match(/<a\b[^>]*>/g) ?? []
  assert.equal(anchors.length, 1, 'only Instagram is linked')
  // The facebook piece is still rendered as an image.
  assert.match(html, /alt="Facebook"/)
})

test('quotes and angle brackets in stored text stay attribute-safe', () => {
  const html = renderSignatureHtml({ ...base, bannerAltText: 'a" onerror="alert(1)' })
  assert.match(html, /alt="a&quot; onerror=&quot;alert\(1\)"/)
})

test('a signature without a manifest falls back to the legacy path', () => {
  const html = renderSignatureHtml({ ...base, layoutManifest: null, assetTokens: null })
  assert.match(html, /signature-banners\//)
})

test('hotspot mode is dropped when NEXT_PUBLIC_APP_URL is missing or not absolute https', () => {
  const saved = process.env.NEXT_PUBLIC_APP_URL
  try {
    // Missing → drop.
    delete process.env.NEXT_PUBLIC_APP_URL
    assert.equal(renderSignatureHtml(base), '', 'no signature markup when the base URL is missing')

    // Not https → drop.
    process.env.NEXT_PUBLIC_APP_URL = 'http://app.example.com'
    assert.equal(renderSignatureHtml(base), '', 'http:// is not acceptable for a hotspot signature')

    // Contains credentials → drop.
    process.env.NEXT_PUBLIC_APP_URL = 'https://user:pass@app.example.com'
    assert.equal(renderSignatureHtml(base), '', 'credentials in the URL are refused')

    // Valid https → render.
    process.env.NEXT_PUBLIC_APP_URL = 'https://app.tetramagnet.com'
    const rendered = renderSignatureHtml(base)
    assert.ok(rendered.length > 0)
    assert.match(rendered, /https:\/\/app\.tetramagnet\.com\/api\/signature-assets\//)
  } finally {
    if (saved === undefined) delete process.env.NEXT_PUBLIC_APP_URL
    else process.env.NEXT_PUBLIC_APP_URL = saved
  }
})

test('preview data: URIs still render even without a valid base URL', () => {
  // The modal supplies pieces as data: URIs (assetUrls) which don't need
  // NEXT_PUBLIC_APP_URL to resolve. Dropping the preview would break the UX
  // for every self-hosted or local install.
  const saved = process.env.NEXT_PUBLIC_APP_URL
  try {
    delete process.env.NEXT_PUBLIC_APP_URL
    const preview = renderSignatureHtml({
      ...base,
      assetTokens: null,
      assetUrls: base.assetTokens!.map(() => 'data:image/jpeg;base64,AAAA'),
    })
    assert.ok(preview.length > 0, 'preview data-URIs still render')
    assert.match(preview, /src="data:image\/jpeg;base64,/)
  } finally {
    if (saved === undefined) delete process.env.NEXT_PUBLIC_APP_URL
    else process.env.NEXT_PUBLIC_APP_URL = saved
  }
})

test('text signature includes YouTube and every configured URL', () => {
  const text = renderSignatureText({ ...base, youtubeUrl: 'https://youtube.com/@brand', linkedinUrl: 'https://linkedin.com/company/tetramagnet' })
  assert.match(text, /^---\n/)
  assert.match(text, /Tetramagnet/)
  assert.match(text, /https:\/\/tetramagnet\.com/)
  assert.match(text, /https:\/\/linkedin\.com\/company\/tetramagnet/)
  assert.match(text, /https:\/\/facebook\.com\/tetramagnet/)
  assert.match(text, /https:\/\/instagram\.com\/tetramagnet/)
  assert.match(text, /https:\/\/youtube\.com\/@brand/)
})
