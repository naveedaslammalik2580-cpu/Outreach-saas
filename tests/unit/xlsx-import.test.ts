/**
 * XLSX parsing, normalization and row-validation tests.
 *
 * Every workbook here is a genuine ZIP + OOXML archive built by
 * tests/fixtures/xlsx.ts — never CSV text with a renamed extension.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildSimpleWorkbook,
  buildWorkbook,
  buildZip,
  deflateRaw,
  workbookFile,
  type RowSpec,
} from '@/tests/fixtures/xlsx'
import { parseWorkbook, WorkbookError, isFormulaCell } from '@/lib/xlsx/parseWorkbook'
import { buildInitialMapping, buildRows, importableRows } from '@/lib/xlsx/buildRows'
import { safeLinkedInUrl, stripControlCharacters } from '@/lib/xlsx/normalize'
import { findFormulaCells, parseCellRef } from '@/lib/xlsx/formulaCells'
import { openZip, ZipError } from '@/lib/xlsx/zip'
import { MAX_IMPORT_ROWS } from '@/lib/workflow/constants'

const HEADERS = ['Email Address', 'First Name', 'last_name', 'Company', 'LinkedIn URL', 'Notes']

function file(bytes: Uint8Array, name = 'leads.xlsx') {
  return workbookFile(bytes, name)
}

async function firstSheet(bytes: Uint8Array, name = 'leads.xlsx') {
  const sheets = await parseWorkbook(file(bytes, name))
  return sheets[0]!
}

/** Parses and validates in one step, with no pre-existing leads. */
async function validate(bytes: Uint8Array, owned: string[] = []) {
  const sheet = await firstSheet(bytes)
  const mapping = buildInitialMapping(sheet.headers)
  return {
    sheet,
    mapping,
    ...buildRows({
      sheet,
      mapping,
      existingOwnerEmails: new Set(owned),
    }),
  }
}

// ── happy path ──────────────────────────────────────────────────────────────

test('imports a valid workbook with required and optional columns', async () => {
  const bytes = buildSimpleWorkbook(HEADERS, [
    ['ada@example.com', 'Ada', 'Lovelace', 'Analytical Engines', 'https://example.com/in/ada', 'Met at a conference'],
    ['grace@example.com', 'Grace', 'Hopper', 'Compilers Inc', '', ''],
  ])

  const { rows, summary } = await validate(bytes)

  assert.equal(summary.totalRows, 2)
  assert.equal(summary.valid, 2)
  assert.equal(summary.invalid, 0)

  const [first, second] = rows
  assert.equal(first!.email, 'ada@example.com')
  assert.equal(first!.firstName, 'Ada')
  assert.equal(first!.lastName, 'Lovelace')
  assert.equal(first!.company, 'Analytical Engines')
  assert.equal(first!.linkedinUrl, 'https://example.com/in/ada')
  assert.equal(first!.notes, 'Met at a conference')
  assert.equal(second!.email, 'grace@example.com')
  // Optional cells left blank must not become "undefined" text.
  assert.equal(second!.notes, '')
})

test('header variations, whitespace and case are normalized', async () => {
  const bytes = buildSimpleWorkbook(
    ['  EMAIL  ', 'FirstName', 'SURNAME', 'organisation', 'linkedin'],
    [['  MiXeD.Case@EXAMPLE.com  ', ' Renée ', ' Ó Súilleabháin ', ' Ünicode Ltd ', 'example.com/in/renee']],
  )

  const { rows, mapping } = await validate(bytes)

  // Mapping is keyed by column position, so repeated header names cannot fuse.
  assert.equal(mapping[0], 'email')
  assert.equal(mapping[2], 'lastName')
  assert.equal(mapping[3], 'company')

  const row = rows[0]!
  assert.equal(row.email, 'mixed.case@example.com', 'email lowercased and trimmed')
  // Names keep their capitalization and Unicode intact.
  assert.equal(row.firstName, 'Renée')
  assert.equal(row.lastName, 'Ó Súilleabháin')
  assert.equal(row.company, 'Ünicode Ltd')
  assert.equal(row.errors.length, 0)
})

test('blank rows are skipped and row numbers stay aligned to the worksheet', async () => {
  const bytes = buildWorkbook([
    {
      name: 'Sheet1',
      rows: [
        HEADERS,
        ['first@example.com', 'First', '', '', '', ''],
        [null, null, null, null, null, null],
        ['', '', '', '', '', ''],
        ['fourth@example.com', 'Fourth', '', '', '', ''],
      ],
    },
  ])

  const { rows } = await validate(bytes)

  assert.equal(rows.length, 2, 'blank rows dropped')
  assert.equal(rows[0]!.rowNumber, 2)
  // Worksheet row 5, not "row 3" — the blank rows still occupy their lines.
  assert.equal(rows[1]!.rowNumber, 5)
})

// ── worksheets ──────────────────────────────────────────────────────────────

test('multiple worksheets are returned, empty ones skipped', async () => {
  const bytes = buildWorkbook([
    { name: 'Empty', rows: [] },
    { name: 'Leads', rows: [HEADERS, ['a@example.com', 'A', '', '', '', '']] },
    { name: 'Archive', rows: [HEADERS, ['b@example.com', 'B', '', '', '', '']] },
  ])

  const sheets = await parseWorkbook(file(bytes))

  assert.equal(sheets.length, 2, 'the empty worksheet is not offered')
  assert.equal(sheets[0]!.name, 'Leads', 'first non-empty sheet comes first')
  assert.equal(sheets[1]!.name, 'Archive')

  // Switching worksheets yields that sheet's own rows.
  assert.equal(sheets[1]!.rows[0]![0], 'b@example.com')
})

// ── row and size limits ─────────────────────────────────────────────────────

function manyRows(count: number): RowSpec[] {
  return Array.from({ length: count }, (_, i) => [
    `lead${i}@example.com`, `First${i}`, '', '', '', '',
  ])
}

test('exactly 500 data rows are accepted', async () => {
  const sheet = await firstSheet(buildSimpleWorkbook(HEADERS, manyRows(MAX_IMPORT_ROWS)))
  assert.equal(sheet.rows.length, MAX_IMPORT_ROWS)
})

test('501 data rows are rejected', async () => {
  await assert.rejects(
    () => parseWorkbook(file(buildSimpleWorkbook(HEADERS, manyRows(MAX_IMPORT_ROWS + 1)))),
    (error: unknown) =>
      error instanceof WorkbookError && /over the 500-row limit/.test(error.message),
  )
})

// ── rejected formats ────────────────────────────────────────────────────────

for (const [name, pattern] of [
  ['leads.csv', /CSV is no longer supported/i],
  ['leads.xls', /legacy \.xls format/i],
  ['leads.xlsm', /Macro-enabled/i],
  ['leads.xlsb', /Binary workbooks/i],
  ['leads.ods', /OpenDocument/i],
  ['leads.numbers', /Apple Numbers/i],
  ['leads.txt', /Plain text/i],
] as const) {
  test(`rejects ${name} by extension`, async () => {
    const bytes = buildSimpleWorkbook(HEADERS, [['a@example.com', '', '', '', '', '']])
    await assert.rejects(
      () => parseWorkbook(file(bytes, name)),
      (error: unknown) => error instanceof WorkbookError && pattern.test(error.message),
    )
  })
}

test('rejects a non-XLSX file renamed to .xlsx', async () => {
  const csv = new TextEncoder().encode('email,firstName\na@example.com,A\n')
  await assert.rejects(
    () => parseWorkbook(file(csv, 'actually-a-csv.xlsx')),
    (error: unknown) => error instanceof WorkbookError,
  )
})

test('rejects an empty file', async () => {
  await assert.rejects(
    () => parseWorkbook(file(new Uint8Array(0), 'empty.xlsx')),
    (error: unknown) => error instanceof WorkbookError && /empty/i.test(error.message),
  )
})

test('rejects a corrupt archive', async () => {
  const bytes = buildSimpleWorkbook(HEADERS, [['a@example.com', '', '', '', '', '']])
  // Truncating destroys the central directory.
  await assert.rejects(
    () => parseWorkbook(file(bytes.slice(0, Math.floor(bytes.length / 2)), 'corrupt.xlsx')),
    (error: unknown) => error instanceof WorkbookError,
  )
})

test('rejects a workbook with no usable worksheet', async () => {
  const bytes = buildWorkbook([{ name: 'Blank', rows: [[null, null]] }])
  await assert.rejects(
    () => parseWorkbook(file(bytes)),
    (error: unknown) => error instanceof WorkbookError,
  )
})

// ── archive expansion limits ────────────────────────────────────────────────

test('archive expansion is bounded before it can exhaust memory', async () => {
  // ~8 MB of zeroes compresses to a few kilobytes: a miniature zip bomb.
  const payload = new Uint8Array(8 * 1024 * 1024)
  const compressed = await deflateRaw(payload)
  assert.ok(compressed.length < payload.length / 50, 'fixture is genuinely compressed')

  const zip = buildZip([{ name: 'bomb.bin', data: payload, compressed }])
  const blob = new Blob([zip as BlobPart])

  await assert.rejects(
    async () => {
      const reader = await openZip(blob, {
        maxEntries: 10,
        maxEntryBytes: 64 * 1024,
        maxTotalBytes: 128 * 1024,
        maxRatio: 1000,
      })
      await reader.readText('bomb.bin')
    },
    (error: unknown) => error instanceof ZipError,
  )
})

test('a suspicious compression ratio is refused from the directory alone', async () => {
  const payload = new Uint8Array(2 * 1024 * 1024)
  const compressed = await deflateRaw(payload)
  const zip = buildZip([{ name: 'ratio.bin', data: payload, compressed }])

  await assert.rejects(
    () => openZip(new Blob([zip as BlobPart]), {
      maxEntries: 10,
      maxEntryBytes: 100 * 1024 * 1024,
      maxTotalBytes: 100 * 1024 * 1024,
      maxRatio: 20,
    }),
    (error: unknown) => error instanceof ZipError && /compression ratio/i.test(error.message),
  )
})

test('too many archive entries are refused', async () => {
  const entries = Array.from({ length: 40 }, (_, i) => ({
    name: `part${i}.xml`,
    data: new TextEncoder().encode('<x/>'),
  }))
  await assert.rejects(
    () => openZip(new Blob([buildZip(entries) as BlobPart]), {
      maxEntries: 10,
      maxEntryBytes: 1024,
      maxTotalBytes: 1024,
      maxRatio: 100,
    }),
    (error: unknown) => error instanceof ZipError && /archive entries/i.test(error.message),
  )
})

// ── formula metadata ────────────────────────────────────────────────────────

test('detects formula cells from workbook metadata, not from text', () => {
  const xml =
    '<sheetData>' +
    '<row r="1"><c r="A1" t="inlineStr"><is><t>Email</t></is></c></row>' +
    '<row r="2"><c r="A2" t="str"><f>CONCATENATE(B2,"@example.com")</f><v>cached@example.com</v></c></row>' +
    '<row r="3"><c r="A3" t="inlineStr"><is><t>plain@example.com</t></is></c></row>' +
    '</sheetData>'

  const found = findFormulaCells(xml)
  assert.ok(found.has('1:0'), 'A2 is row 1, column 0 zero-based')
  assert.ok(!found.has('2:0'), 'a plain cell is not a formula')
})

test('parseCellRef handles multi-letter columns', () => {
  assert.deepEqual(parseCellRef('A1'), { row: 0, column: 0 })
  assert.deepEqual(parseCellRef('B3'), { row: 2, column: 1 })
  assert.deepEqual(parseCellRef('AA10'), { row: 9, column: 26 })
  assert.equal(parseCellRef('nonsense'), null)
})

test('a formula email with a valid cached result is rejected', async () => {
  const bytes = buildWorkbook([
    {
      name: 'Sheet1',
      rows: [
        HEADERS,
        // Cached result is a perfectly well-formed address — the string test
        // would have accepted it. The metadata says otherwise.
        [{ formula: 'CONCATENATE(B2,"@example.com")', value: 'derived@example.com' }, 'derived', '', '', '', ''],
        ['plain@example.com', 'Plain', '', '', '', ''],
      ],
    },
  ])

  const { sheet, rows } = await validate(bytes)

  assert.ok(isFormulaCell(sheet, 0, 0), 'formula metadata reached the parsed sheet')
  assert.deepEqual(rows[0]!.errors, ['EMAIL_FORMULA'])
  assert.equal(rows[0]!.email, '', 'the cached value is not adopted')
  assert.equal(rows[1]!.errors.length, 0, 'the plain row is unaffected')
})

test('a formula email with no cached result is rejected', async () => {
  const bytes = buildWorkbook([
    {
      name: 'Sheet1',
      rows: [HEADERS, [{ formula: 'B2&"@example.com"' }, 'nocache', '', '', '', '']],
    },
  ])

  const { rows } = await validate(bytes)
  assert.deepEqual(rows[0]!.errors, ['EMAIL_FORMULA'])
})

test('literal text starting with = is still rejected', async () => {
  const bytes = buildSimpleWorkbook(HEADERS, [['=1+1', 'Literal', '', '', '', '']])
  const { rows } = await validate(bytes)
  assert.deepEqual(rows[0]!.errors, ['EMAIL_FORMULA'])
})

test('a formula in an optional column does not invalidate the row', async () => {
  const bytes = buildWorkbook([
    {
      name: 'Sheet1',
      rows: [
        HEADERS,
        ['ok@example.com', { formula: 'UPPER(C2)', value: 'Derived' }, '', '', '', ''],
      ],
    },
  ])

  const { rows } = await validate(bytes)
  assert.equal(rows[0]!.errors.length, 0, 'only required fields are gated on formulas')
  assert.equal(rows[0]!.firstName, 'Derived', 'the cached value is still displayed')
})

// ── row-level validation ────────────────────────────────────────────────────

test('classifies missing, invalid, in-file and per-user duplicates', async () => {
  const bytes = buildSimpleWorkbook(HEADERS, [
    ['good@example.com', 'Good', '', '', '', ''],
    ['', 'Missing', '', '', '', ''],
    ['not-an-email', 'Invalid', '', '', '', ''],
    ['GOOD@example.com', 'DupInFile', '', '', '', ''],
    ['owned@example.com', 'OwnedAlready', '', '', '', ''],
  ])

  const { rows, summary } = await validate(bytes, ['owned@example.com'])

  assert.deepEqual(rows[1]!.errors, ['EMAIL_MISSING'])
  assert.deepEqual(rows[2]!.errors, ['EMAIL_INVALID'])
  assert.deepEqual(rows[3]!.errors, ['DUPLICATE_IN_FILE'], 'case-insensitive duplicate')
  assert.deepEqual(rows[4]!.errors, ['DUPLICATE_FOR_USER'])

  // Preview totals must reconcile with the row list.
  assert.equal(summary.totalRows, 5)
  assert.equal(summary.valid, 1)
  assert.equal(summary.invalid, 4)
  assert.equal(summary.duplicateInFile, 1)
  assert.equal(summary.duplicateForUser, 1)
  assert.equal(summary.valid + summary.invalid, summary.totalRows)
  assert.equal(importableRows(rows).length, summary.valid)
})

test('a cross-user match warns without blocking', async () => {
  const sheet = await firstSheet(
    buildSimpleWorkbook(HEADERS, [['shared@example.com', 'Shared', '', '', '', '']]),
  )
  const { rows, summary } = buildRows({
    sheet,
    mapping: buildInitialMapping(sheet.headers),
    existingOwnerEmails: new Set(),
    otherUserEmails: new Set(['shared@example.com']),
  })

  assert.equal(rows[0]!.errors.length, 0, 'not an error')
  assert.match(rows[0]!.warning ?? '', /another user/i)
  assert.equal(summary.valid, 1)
})

test('an unmapped email column makes every row invalid', async () => {
  const sheet = await firstSheet(
    buildSimpleWorkbook(HEADERS, [['a@example.com', 'A', '', '', '', '']]),
  )
  const mapping = buildInitialMapping(sheet.headers)
  mapping[0] = ''

  const { rows } = buildRows({ sheet, mapping, existingOwnerEmails: new Set() })
  assert.deepEqual(rows[0]!.errors, ['EMAIL_MISSING'])
})

test('remapping email to another column changes which value is read', async () => {
  const sheet = await firstSheet(
    buildSimpleWorkbook(['Primary', 'Secondary'], [['first@example.com', 'second@example.com']]),
  )
  const { rows } = buildRows({
    sheet,
    mapping: ['', 'email'],
    existingOwnerEmails: new Set(),
  })
  assert.equal(rows[0]!.email, 'second@example.com')
})

// ── content safety ──────────────────────────────────────────────────────────

test('unsafe URLs are dropped, http and https kept', () => {
  assert.equal(safeLinkedInUrl('javascript:alert(1)'), '')
  assert.equal(safeLinkedInUrl('data:text/html,<script>'), '')
  assert.equal(safeLinkedInUrl('file:///etc/passwd'), '')
  assert.equal(safeLinkedInUrl('https://example.com/in/x'), 'https://example.com/in/x')
  assert.equal(safeLinkedInUrl('http://example.com/in/x'), 'http://example.com/in/x')
  assert.equal(safeLinkedInUrl('example.com/in/x'), 'https://example.com/in/x')
})

test('control characters are stripped from imported text', async () => {
  const nasty = `Ac${String.fromCharCode(7)}me${String.fromCharCode(27)}[31m Corp`
  const bytes = buildSimpleWorkbook(HEADERS, [['safe@example.com', 'A', '', nasty, '', '']])

  const { rows } = await validate(bytes)
  assert.equal(rows[0]!.company, 'Acme[31m Corp')
  assert.equal(stripControlCharacters(nasty), 'Acme[31m Corp')
})

test('markup in a cell is carried as plain text, never as HTML', async () => {
  const payload = '<script>alert(1)</script>'
  const bytes = buildSimpleWorkbook(HEADERS, [['xss@example.com', payload, '', '', '', '']])

  const { rows } = await validate(bytes)
  // Preserved verbatim as text; React escapes it at render time.
  assert.equal(rows[0]!.firstName, payload)
})
