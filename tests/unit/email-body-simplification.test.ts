/**
 * Outreach bodies are reduced to what a person could have typed.
 *
 * The goal is the Primary tab: wrapper tables, background colours and font
 * overrides are what make a cold email read as bulk mail to the receiving
 * client before anyone has read a word of it. Bold, links and paragraphs stay.
 *
 * Also pinned here: no unsubscribe footer goes out any more, while the route
 * that honours already-delivered links keeps working.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { simplifyEmailHtml } from '@/lib/email/bodyHtml'
import { createHarness, seedBasics, type Harness } from './helpers/service-harness'

// ── the simplifier ──────────────────────────────────────────────────────────

test('plain text and simple formatting pass through untouched', () => {
  assert.equal(simplifyEmailHtml('Hi John,<br>How are you?'), 'Hi John,<br>How are you?')
  assert.equal(
    simplifyEmailHtml('<p>Hi <b>John</b>, and <strong>welcome</strong></p>'),
    '<p>Hi <b>John</b>, and <strong>welcome</strong></p>',
  )
  assert.equal(simplifyEmailHtml('<i>soon</i> and <em>later</em>'), '<i>soon</i> and <em>later</em>')
  assert.equal(simplifyEmailHtml('<ul><li>one</li><li>two</li></ul>'), '<ul><li>one</li><li>two</li></ul>')
  assert.equal(simplifyEmailHtml(''), '')
})

test('a wrapper table around the message is removed, its text kept', () => {
  const pasted =
    '<table width="600" bgcolor="#f4f6f9" style="background-color:#f4f6f9;padding:40px">' +
    '<tbody><tr><td style="padding:32px;font-family:Arial">' +
    '<p style="color:#444">Hi John, <b>this matters</b></p>' +
    '</td></tr></tbody></table>'
  const out = simplifyEmailHtml(pasted)

  assert.doesNotMatch(out, /<table|<tbody|<tr|<td/)
  assert.doesNotMatch(out, /background|bgcolor|font-family|padding|color:/)
  assert.ok(out.includes('Hi John, <b>this matters</b>'))
  assert.ok(out.includes('<p>'), 'the paragraph itself survives, stripped of its style')
})

test('style, class and colour attributes never survive on a kept tag', () => {
  const out = simplifyEmailHtml('<p style="color:#ff0000;font-family:Georgia" class="lead">Hello</p>')
  assert.equal(out, '<p>Hello</p>')
})

test('divs become line breaks rather than running the text together', () => {
  const out = simplifyEmailHtml('<div>Line one</div><div>Line two</div>')
  assert.ok(!out.includes('Line oneLine two'), 'the lines must stay separate')
  assert.ok(out.includes('Line one'))
  assert.ok(out.includes('Line two'))
  assert.match(out, /Line one<br>Line two/)
})

test('deep nesting does not leave a stack of blank lines', () => {
  const out = simplifyEmailHtml('<div><div><div>Only line</div></div></div>')
  assert.equal(out, 'Only line', 'leading and trailing breaks are trimmed away')

  const between = simplifyEmailHtml('<div><div>A</div></div><div><div>B</div></div>')
  assert.doesNotMatch(between, /(<br>\s*){3,}/, 'no gap nobody typed')
})

test('links keep their destination and always open in a new tab', () => {
  const out = simplifyEmailHtml('<a href="https://example.com" style="color:#f00" class="btn">Book a call</a>')
  assert.equal(out, '<a href="https://example.com" target="_blank" rel="noopener noreferrer">Book a call</a>')
})

test('a link that is not http, https or mailto loses its destination', () => {
  assert.equal(simplifyEmailHtml('<a href="javascript:alert(1)">Click</a>'), '<a>Click</a>')
  assert.ok(simplifyEmailHtml('<a href="mailto:a@b.com">Mail</a>').includes('href="mailto:a@b.com"'))
})

test('script and style blocks go, contents and all', () => {
  const out = simplifyEmailHtml('<style>p{color:red}</style><p>Kept</p><script>alert(1)</script>')
  assert.equal(out, '<p>Kept</p>')
})

test('an image in the body keeps its source but loses its styling', () => {
  // Not in the brief either way. Dropping it would delete content the author
  // put there, so it is kept — stripped of layout, like everything else.
  const out = simplifyEmailHtml('<img src="https://example.com/a.png" alt="A" style="border:4px solid red" width="200">')
  assert.equal(out, '<img src="https://example.com/a.png" alt="A" width="200">')
})

test('Office and custom container tags are unwrapped', () => {
  const out = simplifyEmailHtml('<o:p><span style="font-family:Calibri">Pasted from Word</span></o:p>')
  assert.ok(out.includes('Pasted from Word'))
  assert.doesNotMatch(out, /<span|font-family|o:p/)
})

// ── what actually reaches the provider ──────────────────────────────────────

const send = (h: Harness, key: string, body: string) =>
  h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js').dispatchOutreach({
    brandId: 'brand1', workspaceId: 'ws1', ownerId: 'owner1', leadId: 'lead1', senderAccountId: 'snd1',
    subject: 'Hello', body, source: 'MANUAL' as never, idempotencyKey: key,
  })

test('no unsubscribe footer goes out, in either part of the message', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const result = await send(h, 'nofooter', 'Hi there,\nWould you be open to a quick chat?')
  assert.equal(result.ok, true)

  const call = h.provider.calls[0]!
  for (const part of [call.html ?? '', call.text ?? '']) {
    assert.doesNotMatch(part, /unsubscribe/i)
    assert.doesNotMatch(part, /stop receiving/i)
  }
  assert.ok((call.html ?? '').includes('Would you be open to a quick chat?'))
})

test('the token is still recorded, so links already delivered keep working', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const result = await send(h, 'token-kept', 'Body')
  const log = h.prisma.emailLog.rows.find((r) => r['id'] === result.emailLogId)!
  // `/api/unsubscribe` resolves a token to its EmailLog. Minting one per send
  // costs nothing and keeps that route meaningful for messages already sent.
  assert.match(String(log['unsubscribeToken'] ?? ''), /^[0-9a-f]{64}$/)
})

test('a styled template body is flattened before it reaches the provider', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await send(h, 'flatten',
    '<table style="background-color:#eef"><tr><td style="font-family:Georgia;color:#333">' +
    'Hi John, <b>this matters</b></td></tr></table>')

  const html = h.provider.calls[0]!.html ?? ''
  // The tracking pixel carries the only inline style left in the body region.
  const body = html.slice(0, html.indexOf('<img'))
  assert.doesNotMatch(body, /<table|<td|<tr/)
  assert.doesNotMatch(body, /background-color|font-family|color:#/)
  assert.ok(html.includes('Hi John, <b>this matters</b>'))
})

test('the tracking pixel survives the simplification', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await send(h, 'pixel', 'Body copy')
  const html = h.provider.calls[0]!.html ?? ''
  assert.match(html, /<img src="[^"]*\/api\/track\/open\/[^"]+" width="1" height="1"/)
})
