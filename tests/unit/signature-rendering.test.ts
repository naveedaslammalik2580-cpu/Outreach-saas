/**
 * Phase 3: the resolved signature is rendered into the outbound message.
 *
 * Two halves. The renderer is pure and is tested directly on its output, since
 * what matters is markup that survives Outlook and a client that blocks remote
 * images. The dispatch half asserts the seam: the provider receives the
 * signature, the stored log does not, and nothing about a signature can stop a
 * message going out.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createHarness, seedBasics, type Harness } from './helpers/service-harness'
import {
  renderSignatureHtml,
  renderSignatureText,
  bannerImageUrl,
  type SignatureForRender,
} from '@/lib/email/signatureRenderer'

const env = process.env as Record<string, string | undefined>
const APP_URL = 'https://app.tetramagnet.com'
// Set, not ??=: CI provides its own NEXT_PUBLIC_APP_URL dummy, and the
// assertions below pin this exact configured base URL.
env.NEXT_PUBLIC_APP_URL = APP_URL

const TOKEN = '11111111-1111-4111-8111-111111111111'

const full: SignatureForRender = {
  bannerToken: TOKEN,
  bannerAltText: 'Tetramagnet',
  bannerLink: 'https://tetramagnet.com/offer',
  websiteUrl: 'https://tetramagnet.com',
  linkedinUrl: 'https://linkedin.com/company/tetramagnet',
  facebookUrl: 'https://facebook.com/tetramagnet',
  instagramUrl: 'https://instagram.com/tetramagnet',
  xUrl: 'https://x.com/tetramagnet',
  showSocialLinks: true,
  brandName: 'Tetramagnet',
}

// ── the renderer ────────────────────────────────────────────────────────────

test('the banner points at the public route on the configured base URL', () => {
  assert.equal(bannerImageUrl(TOKEN), `${APP_URL}/api/signature-banners/${TOKEN}`)
  const html = renderSignatureHtml(full)
  assert.ok(html.includes(`src="${APP_URL}/api/signature-banners/${TOKEN}"`))
})

test('an unset base URL falls back to the relative path rather than localhost', () => {
  const saved = env.NEXT_PUBLIC_APP_URL
  delete env.NEXT_PUBLIC_APP_URL
  try {
    // A localhost URL in an <img src> resolves to the *reader's* machine and
    // loads nothing; a relative path at least works when read through this
    // deployment.
    assert.equal(bannerImageUrl(TOKEN), `/api/signature-banners/${TOKEN}`)
    assert.doesNotMatch(renderSignatureHtml(full), /localhost/)
  } finally {
    env.NEXT_PUBLIC_APP_URL = saved
  }
})

test('the layout is a table with inline styles and no stylesheet', () => {
  const html = renderSignatureHtml(full)
  assert.match(html, /<table[^>]+role="presentation"/, 'tables, not flexbox or grid')
  assert.doesNotMatch(html, /<style/i, 'clients strip style blocks')
  assert.doesNotMatch(html, /class=/, 'no classes to hang styles on')
  assert.match(html, /^<hr style="border:none;border-top:1px solid #eee;margin:24px 0" \/>/)
  // Every element that is styled is styled on itself.
  for (const tag of html.match(/<(table|td|a|img|span)\b[^>]*>/g) ?? []) {
    assert.ok(/style="/.test(tag), `expected an inline style on ${tag}`)
  }
})

test('the banner is wrapped in its link only when one is configured', () => {
  const linked = renderSignatureHtml(full)
  assert.match(linked, /<a href="https:\/\/tetramagnet\.com\/offer"[^>]*target="_blank"[^>]*>\s*<img/)

  const bare = renderSignatureHtml({ ...full, bannerLink: null })
  assert.ok(bare.includes('<img'), 'the banner itself is still there')
  assert.doesNotMatch(bare, /<a href="[^"]*"[^>]*>\s*<img/, 'no empty anchor around it')
})

test('every link opens in a new tab and carries the alt text', () => {
  const html = renderSignatureHtml(full)
  const anchors = html.match(/<a\b[^>]*>/g) ?? []
  assert.equal(anchors.length, 6, 'the banner plus five social links')
  for (const anchor of anchors) {
    assert.match(anchor, /target="_blank"/)
    assert.match(anchor, /rel="noopener noreferrer"/)
  }
  assert.ok(html.includes('alt="Tetramagnet"'))
})

test('only configured social links are shown', () => {
  const html = renderSignatureHtml({
    ...full, facebookUrl: null, instagramUrl: '', xUrl: '   ',
  })
  assert.ok(html.includes('>Website</a>'))
  assert.ok(html.includes('>LinkedIn</a>'))
  assert.ok(!html.includes('>Facebook</a>'))
  assert.ok(!html.includes('>Instagram</a>'))
  assert.ok(!html.includes('>X</a>'))
})

test('social icons are text, never remote images', () => {
  // Clients block remote images for unknown senders, which is precisely when an
  // icon row becomes a line of broken-image boxes.
  const html = renderSignatureHtml(full)
  const images = html.match(/<img\b[^>]*>/g) ?? []
  assert.equal(images.length, 1, 'the banner is the only image')
})

test('no social section at all when none is configured or the brand switched them off', () => {
  const noneSet = renderSignatureHtml({
    ...full, websiteUrl: null, linkedinUrl: null, facebookUrl: null, instagramUrl: null, xUrl: null,
  })
  assert.ok(noneSet.includes('<img'), 'the banner is unaffected')
  for (const label of ['Website', 'LinkedIn', 'Facebook', 'Instagram', 'X<']) {
    assert.ok(!noneSet.includes(label), `${label} must not appear`)
  }

  const switchedOff = renderSignatureHtml({ ...full, showSocialLinks: false })
  assert.ok(!switchedOff.includes('>LinkedIn</a>'))
  assert.ok(switchedOff.includes('<img'))
})

test('nothing renders when there is neither a banner nor a link', () => {
  assert.equal(renderSignatureHtml({ bannerToken: '', showSocialLinks: false }), '')
})

test('a non-http URL never reaches an anchor', () => {
  const html = renderSignatureHtml({
    ...full,
    bannerLink: 'javascript:alert(1)',
    websiteUrl: 'data:text/html,<script>alert(1)</script>',
  })
  assert.doesNotMatch(html, /javascript:/i)
  assert.doesNotMatch(html, /data:text\/html/i)
  assert.ok(!html.includes('>Website</a>'))
  assert.ok(html.includes('<img'), 'the banner survives a bad link')
})

test('quotes in stored text cannot break out of an attribute', () => {
  const html = renderSignatureHtml({ ...full, bannerAltText: 'a" onerror="alert(1)' })
  // The payload survives as inert text; what matters is that its quotes are
  // encoded, so it stays inside the attribute instead of closing it and
  // starting a new one.
  assert.ok(html.includes('alt="a&quot; onerror=&quot;alert(1)"'))
  assert.doesNotMatch(html, /onerror="/, 'never a real handler attribute')
})

test('the plain-text footer is the company and its site, not markup', () => {
  // Legacy path: unchanged from Phase 3. Only the brand and website appear.
  assert.equal(renderSignatureText(full), '---\nTetramagnet\nhttps://tetramagnet.com')
  assert.equal(renderSignatureText({ ...full, websiteUrl: null }), '---\nTetramagnet')
  assert.equal(renderSignatureText({ ...full, brandName: null, websiteUrl: null }), '')
  assert.doesNotMatch(renderSignatureText(full), /[<>]/)
})

test('a legacy signature with YouTube set adds only the YouTube line', () => {
  // YouTube is the one field the pre-Phase-A text footer had no place for.
  // Every OTHER social is deliberately left out of the legacy text so already
  // sent-configuration is not silently changed.
  assert.equal(
    renderSignatureText({ ...full, youtubeUrl: 'https://youtube.com/@tetramagnet' }),
    '---\nTetramagnet\nhttps://tetramagnet.com\nhttps://youtube.com/@tetramagnet',
  )
  // Suppressed when Show Social Links is off.
  assert.equal(
    renderSignatureText({ ...full, youtubeUrl: 'https://youtube.com/@tetramagnet', showSocialLinks: false }),
    '---\nTetramagnet\nhttps://tetramagnet.com',
  )
})

// ── dispatch ────────────────────────────────────────────────────────────────

const SIGNATURE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

async function harnessWithSignature(attach: 'brand' | 'sender' | 'none') {
  const h = createHarness()
  await seedBasics(h.prisma)
  await h.prisma.emailSignature.create({
    data: {
      id: SIGNATURE_ID, brandId: 'brand1', workspaceId: 'ws1', name: 'Main',
      isActive: true, isBrandDefault: true, bannerToken: TOKEN, bannerMimeType: 'image/png',
      bannerImageData: Buffer.from('banner bytes that must never enter an email'),
      bannerImageUrl: `${APP_URL}/api/signature-banners/${TOKEN}`,
      bannerAltText: 'Tetramagnet', bannerLink: 'https://tetramagnet.com/offer',
      websiteUrl: 'https://tetramagnet.com', linkedinUrl: 'https://linkedin.com/company/tetramagnet',
      showSocialLinks: true,
    },
  })
  if (attach === 'brand') {
    await h.prisma.brand.update({ where: { id: 'brand1' }, data: { defaultSignatureId: SIGNATURE_ID } })
  }
  if (attach === 'sender') {
    await h.prisma.senderAccount.update({ where: { id: 'snd1' }, data: { signatureId: SIGNATURE_ID } })
  }
  return h
}

const send = (h: Harness, key: string) =>
  h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js').dispatchOutreach({
    brandId: 'brand1', workspaceId: 'ws1', ownerId: 'owner1', leadId: 'lead1', senderAccountId: 'snd1',
    subject: 'Hello', body: 'Message copy', source: 'MANUAL' as never, idempotencyKey: key,
  })

test('a resolved signature reaches the provider but never the stored log', async () => {
  const h = await harnessWithSignature('brand')
  const result = await send(h, 'sig-1')
  assert.equal(result.ok, true)

  const html = h.provider.calls[0]!.html ?? ''
  assert.ok(html.includes(`/api/signature-banners/${TOKEN}`), 'the banner is in the sent HTML')
  assert.ok(html.includes('>LinkedIn</a>'))
  // Order matters: the message, then the tracking pixel, then the signature.
  assert.ok(html.indexOf('Message copy') < html.indexOf('signature-banners'))
  assert.ok(html.indexOf('track/open') < html.indexOf('signature-banners'))
  assert.doesNotMatch(html, /Unsubscribe/i, 'no footer goes out any more')

  const log = h.prisma.emailLog.rows.find((r) => r['id'] === result.emailLogId)!
  assert.equal(log['resolvedSignatureId'], SIGNATURE_ID)
  assert.doesNotMatch(String(log['body'] ?? ''), /signature-banners/, 'the log keeps the original copy')
  assert.equal(log['body'], 'Message copy')
})

test('no signature configured means the message is exactly what it was before', async () => {
  const h = await harnessWithSignature('none')
  const result = await send(h, 'sig-2')
  assert.equal(result.ok, true)

  const html = h.provider.calls[0]!.html ?? ''
  assert.ok(!html.includes('signature-banners'))
  assert.ok(!html.includes('<hr'), 'with no signature there is no divider either')
  const log = h.prisma.emailLog.rows.find((r) => r['id'] === result.emailLogId)!
  assert.equal(log['resolvedSignatureId'], null)
})

test('a sender override renders that signature, through the shared sender path', async () => {
  const h = await harnessWithSignature('sender')
  const sender = h.load<typeof import('@/lib/email/sender')>('lib/email/sender.js')
  const result = await sender.sendEmail({
    to: 'lea.dee@example.com', senderAccountId: 'snd1', subject: 'Retry', body: 'Body',
    leadId: 'lead1', sentById: 'owner1', idempotencyKey: sender.retryIdempotencyKey('orig', 1),
  })
  assert.equal(result.success, true)
  // Campaigns, follow-ups and retries all arrive here, so one assertion covers
  // every path that is not a direct dispatch call.
  assert.ok((h.provider.calls[0]!.html ?? '').includes(`/api/signature-banners/${TOKEN}`))
})

test('a signature that cannot be loaded does not block the send', async () => {
  const h = await harnessWithSignature('brand')
  const model = h.prisma.emailSignature as unknown as { findUnique: () => Promise<unknown> }
  model.findUnique = () => Promise.reject(new Error('signature store unavailable'))

  const result = await send(h, 'sig-3')
  assert.equal(result.ok, true, 'the message still goes out')
  const html = h.provider.calls[0]!.html ?? ''
  assert.ok(!html.includes('signature-banners'), 'simply without the signature')
  assert.ok(html.includes('Message copy'))
})

test('the plain-text part carries the text footer, never the markup', async () => {
  const h = await harnessWithSignature('brand')
  await send(h, 'sig-4')
  const text = h.provider.calls[0]!.text ?? ''
  // The company line is the *brand's* name, which seedBasics calls Tetragenuis.
  assert.ok(text.includes('---\nTetragenuis\nhttps://tetramagnet.com'), text)
  assert.doesNotMatch(text, /<table|<img|<a /, 'no markup in the text part')
  assert.doesNotMatch(text, /stop receiving these emails/i, 'the text footer is gone too')
})

// ── transactional mail ──────────────────────────────────────────────────────

test('transactional email cannot acquire a signature', () => {
  // Password resets and verification links are sent straight through Resend and
  // never touch dispatch, which is the only place a signature is attached. A
  // source assertion, because the guarantee is structural: it holds for every
  // transactional message, including ones added later.
  const repoRoot = path.resolve(__dirname, '..', '..', '..')
  const source = readFileSync(path.join(repoRoot, 'lib/email/transactional.ts'), 'utf8')
  assert.doesNotMatch(source, /signatureRenderer|dispatchOutreach|resolveSignatureForSend/)
})
