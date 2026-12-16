/**
 * CSV lead import: same worksheet shape, mapping and validation as XLSX.
 *
 * Pinned here: quoted fields with commas and newlines, BOM, CRLF, semicolon
 * delimiter, bad rows classified by the shared row builder, and the file
 * guards (extension, empty, header-only, unterminated quote, row limit).
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { parseCsv, parseCsvText } from '@/lib/xlsx/parseCsv'
import { parseImportFile } from '@/lib/xlsx/parseImportFile'
import { WorkbookError } from '@/lib/xlsx/parseWorkbook'
import { buildInitialMapping, buildRows } from '@/lib/xlsx/buildRows'
import { MAX_IMPORT_ROWS } from '@/lib/workflow/constants'

const csvFile = (text: string, name = 'leads.csv') =>
  new File([text], name, { type: 'text/csv' })

test('parses headers and rows, quoted commas and escaped quotes included', async () => {
  const sheets = await parseCsv(csvFile(
    'Email,First Name,Company,Notes\r\n' +
    'a@example.com,Ana,"Acme, Inc.","Said ""yes"""\r\n' +
    'b@example.com,Ben,Beta,plain\r\n',
  ))
  assert.equal(sheets.length, 1)
  const sheet = sheets[0]!
  assert.equal(sheet.name, 'CSV')
  assert.deepEqual(sheet.headers, ['Email', 'First Name', 'Company', 'Notes'])
  assert.deepEqual(sheet.rows[0], ['a@example.com', 'Ana', 'Acme, Inc.', 'Said "yes"'])
  assert.deepEqual(sheet.rows[1], ['b@example.com', 'Ben', 'Beta', 'plain'])
})

test('handles BOM, LF endings, quoted newlines and blank lines', async () => {
  const sheets = await parseCsv(csvFile(
    '\uFEFFEmail,Notes\n' +
    'a@example.com,"line one\nline two"\n' +
    '\n' +
    'b@example.com,ok\n',
  ))
  const sheet = sheets[0]!
  assert.deepEqual(sheet.headers, ['Email', 'Notes'])
  assert.equal(sheet.rows.length, 2)
  assert.equal(sheet.rows[0]![1], 'line one\nline two')
})

test('sniffs a semicolon delimiter (Excel in many locales)', () => {
  const rows = parseCsvText('Email;Company\na@example.com;Acme, Inc.\n')
  assert.deepEqual(rows, [['Email', 'Company'], ['a@example.com', 'Acme, Inc.']])
})

test('rows go through the shared mapping and validation, bad rows included', async () => {
  const sheets = await parseImportFile(csvFile(
    'Email,First Name,Company\n' +
    'good@example.com,Good,Acme\n' +
    'not-an-email,Bad,Acme\n' +
    'good@example.com,Dupe,Acme\n' +
    'taken@example.com,Taken,Acme\n',
  ))
  const sheet = sheets[0]!
  const { rows, summary } = buildRows({
    sheet,
    mapping: buildInitialMapping(sheet.headers),
    existingOwnerEmails: new Set(['taken@example.com']),
  })
  assert.equal(summary.totalRows, 4)
  assert.equal(summary.valid, 1)
  assert.deepEqual(rows[1]!.errors, ['EMAIL_INVALID'])
  assert.deepEqual(rows[2]!.errors, ['DUPLICATE_IN_FILE'])
  assert.deepEqual(rows[3]!.errors, ['DUPLICATE_FOR_USER'])
})

test('rejects empty, header-only, unterminated-quote and disguised files', async () => {
  await assert.rejects(() => parseCsv(csvFile('')),
    (e: unknown) => e instanceof WorkbookError && /empty/i.test(e.message))
  await assert.rejects(() => parseCsv(csvFile('Email,Company\n')),
    (e: unknown) => e instanceof WorkbookError && /no lead rows/i.test(e.message))
  await assert.rejects(() => parseCsv(csvFile('Email,Notes\na@example.com,"never closed\n')),
    (e: unknown) => e instanceof WorkbookError && /never closed/i.test(e.message))
  await assert.rejects(() => parseCsv(csvFile('PK\u0003\u0004binary\u0000stuff')),
    (e: unknown) => e instanceof WorkbookError && /does not look like a CSV/i.test(e.message))
})

test('rejects a CSV over the row limit', async () => {
  const many = ['Email', ...Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => `u${i}@example.com`)].join('\n')
  await assert.rejects(() => parseCsv(csvFile(many)),
    (e: unknown) => e instanceof WorkbookError && /row limit/i.test(e.message))
})

test('parseImportFile still refuses unsupported extensions', async () => {
  await assert.rejects(() => parseImportFile(csvFile('a,b\n1,2\n', 'leads.txt')),
    (e: unknown) => e instanceof WorkbookError && /Plain text/i.test(e.message))
  await assert.rejects(() => parseImportFile(csvFile('a,b\n1,2\n', 'leads.json')),
    (e: unknown) => e instanceof WorkbookError && /\.xlsx.*\.csv/i.test(e.message))
})
