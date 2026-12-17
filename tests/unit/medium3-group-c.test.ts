/**
 * Medium batch 3, group C — findings 53, 54, 56.
 * Import limits, template escaping / subject CRLF, and the pure constants
 * behind the env/CSP tightening. (validateEnv itself is not exercised here:
 * it reads process.env and the database-role guard at call time.)
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import {
  extractVariables,
  renderPlainTextTemplate,
  renderSubjectTemplate,
  renderTemplate,
  TemplateRenderError,
} from '../../lib/email/renderer'
import { simplifyEmailHtml } from '../../lib/email/bodyHtml'
import { sanitiseEmail, sanitiseHeaderValue } from '../../lib/security/sanitiser'
import { DEFAULT_ZIP_LIMITS } from '../../lib/xlsx/zip'
import {
  MAX_IMPORT_CELL_CHARS,
  MAX_IMPORT_COLUMNS,
  MAX_IMPORT_REQUEST_BYTES,
  MAX_IMPORT_SHEETS,
  MAX_WORKBOOK_BYTES,
} from '../../lib/workflow/constants'

describe('finding 54 — template variables are escaped', () => {
  it('escapes lead-field markup in an HTML body', () => {
    const out = renderTemplate('<p>Hi {{firstName}} at {{company}}</p>', {
      firstName: '<img src=x onerror=alert(1)>',
      company: 'A & B <a href="https://evil.example">click</a>',
    })
    assert.equal(out.includes('<img'), false)
    assert.equal(out.includes('<a href="https://evil.example">'), false)
    assert.match(out, /&lt;img/)
    assert.match(out, /A &amp; B/)
    // The template's own markup is untouched.
    assert.match(out, /^<p>Hi /)
  })

  it('does not let triple-stache bypass escaping', () => {
    const out = renderTemplate('{{{company}}}', { company: '<b>x</b>' })
    assert.equal(out, '&lt;b&gt;x&lt;/b&gt;')
  })

  it('fails instead of returning the raw template on a compile error', () => {
    assert.throws(
      () => renderTemplate('{{#if company}}hello', { company: 'Acme' }),
      TemplateRenderError,
    )
  })

  it('renders plain text without entities and flattens line breaks', () => {
    const out = renderPlainTextTemplate('Hi {{firstName}} & welcome', {
      firstName: 'Ada\r\nBcc: victim@example.com',
    })
    assert.equal(out, 'Hi Ada Bcc: victim@example.com & welcome')
    assert.equal(/[\r\n]/.test(out), false)
  })

  it('strips CR/LF from subject template and values', () => {
    const out = renderSubjectTemplate('Hello {{company}}\r\nX-Injected: 1', {
      company: 'Acme\r\nBcc: victim@example.com',
    })
    assert.equal(/[\r\n]/.test(out), false)
    assert.match(out, /^Hello Acme Bcc: victim@example\.com X-Injected: 1$/)
  })

  it('extractVariables still finds double- and triple-stache names', () => {
    assert.deepEqual(extractVariables('{{firstName}} {{{company}}} {{firstName}}'), [
      'firstName',
      'company',
    ])
  })
})

describe('finding 54 — header sanitising', () => {
  it('sanitiseHeaderValue removes CR/LF and controls', () => {
    assert.equal(
      sanitiseHeaderValue('Acme\r\nBcc: victim@example.com\u0007'),
      'Acme Bcc: victim@example.com',
    )
  })

  it('sanitiseEmail cannot carry a header injection', () => {
    assert.equal(
      sanitiseEmail('  User@Example.com\r\nBcc: victim@example.com '),
      'user@example.com bcc: victim@example.com',
    )
  })

  it('body simplifier refuses URLs with embedded whitespace/controls', () => {
    const out = simplifyEmailHtml('<p><a href="java\tscript:alert(1)">x</a></p>')
    assert.equal(out.includes('href'), false)
  })
})

describe('finding 53 — import structural limits', () => {
  it('request cap is the file cap plus a small multipart allowance', () => {
    assert.ok(MAX_IMPORT_REQUEST_BYTES > MAX_WORKBOOK_BYTES)
    assert.ok(MAX_IMPORT_REQUEST_BYTES - MAX_WORKBOOK_BYTES <= 64 * 1024)
  })

  it('zip expansion budget is far below the old 64 MB / 128 MB', () => {
    assert.ok(DEFAULT_ZIP_LIMITS.maxEntryBytes <= 16 * 1024 * 1024)
    assert.ok(DEFAULT_ZIP_LIMITS.maxTotalBytes <= 32 * 1024 * 1024)
    assert.ok(DEFAULT_ZIP_LIMITS.maxEntries <= 128)
    assert.ok(DEFAULT_ZIP_LIMITS.maxRatio <= 100)
  })

  it('sheet/column/cell caps are finite and sane for a 500-row import', () => {
    assert.ok(MAX_IMPORT_SHEETS >= 1 && MAX_IMPORT_SHEETS <= 20)
    assert.ok(MAX_IMPORT_COLUMNS >= 8 && MAX_IMPORT_COLUMNS <= 64)
    assert.ok(MAX_IMPORT_CELL_CHARS >= 254 && MAX_IMPORT_CELL_CHARS <= 5000)
  })
})
