import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderTemplate, renderPlainTextTemplate, renderSubjectTemplate, stripHeaderControls, TemplateRenderError } from '../../lib/email/renderer'

test('renderer exports restored after build26 rewrite', () => {
  assert.equal(typeof renderSubjectTemplate, 'function')
  assert.equal(typeof renderPlainTextTemplate, 'function')
  assert.equal(typeof stripHeaderControls, 'function')
  assert.ok(new TemplateRenderError('x') instanceof Error)
})

test('subject strips CRLF header injection', () => {
  assert.equal(renderSubjectTemplate('Hello {{company}}\r\nX-Injected: 1', { company: 'Acme\r\nBcc: a@b.c' }), 'Hello Acme Bcc: a@b.c X-Injected: 1')
})

test('html body escapes variable markup, plain text does not', () => {
  assert.equal(renderTemplate('Hi {{firstName}}', { firstName: '<b>A</b>' }), 'Hi &lt;b&gt;A&lt;/b&gt;')
  assert.equal(renderPlainTextTemplate('Hi {{firstName}} & welcome', { firstName: 'A & B' }), 'Hi A & B & welcome')
})
