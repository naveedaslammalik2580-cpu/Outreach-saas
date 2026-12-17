/**
 * Reads a CSV lead file into the same shape the XLSX reader produces, so the
 * whole import flow after parsing — column mapping, validation, duplicate
 * detection, server preview, batch creation — is shared, not duplicated.
 *
 * Hand-written on purpose: the grammar needed here is small (RFC 4180 quoted
 * fields, `""` escapes, CRLF/LF, a leading BOM from Excel exports) and a new
 * dependency for it would be one more thing to audit. The delimiter is
 * sniffed from the header line — comma, semicolon (Excel in many locales) or
 * tab — counting only separators outside quotes.
 *
 * Same guards as the workbook path: extension and size are checked before
 * parsing, row limit after, and every failure is a `WorkbookError` carrying a
 * message safe to show a user. Formula cells cannot exist in CSV; a cell
 * starting with `=` is plain text here and goes through the same validation
 * as any other value.
 */
import {
  CSV_EXTENSION,
  MAX_IMPORT_CELL_CHARS,
  MAX_IMPORT_COLUMNS,
  MAX_IMPORT_ROWS,
  MAX_WORKBOOK_BYTES,
  MAX_WORKBOOK_LABEL,
} from '@/lib/workflow/constants'
import { WorkbookError, type ParsedWorksheet } from './parseWorkbook'

// Same structural caps as the XLSX path (#53), from shared constants.
const MAX_CELL_LENGTH = MAX_IMPORT_CELL_CHARS
const MAX_COLUMNS = MAX_IMPORT_COLUMNS

function assertAcceptableCsv(file: File): void {
  if (!file.name.toLowerCase().endsWith(CSV_EXTENSION)) {
    throw new WorkbookError(
      `Only Excel workbooks (.xlsx) and CSV files (${CSV_EXTENSION}) are supported.`,
    )
  }
  if (file.size === 0) {
    throw new WorkbookError('That file is empty. Upload a file that contains lead rows.')
  }
  if (file.size > MAX_WORKBOOK_BYTES) {
    throw new WorkbookError(
      `That file is larger than the ${MAX_WORKBOOK_LABEL} limit. Split it into smaller files and import them one at a time.`,
    )
  }
}

/** Picks the delimiter with the most unquoted occurrences on the first line. */
function sniffDelimiter(text: string): string {
  const firstLine = text.split(/\r\n|\r|\n/, 1)[0] ?? ''
  let best = ','
  let bestCount = 0
  for (const candidate of [',', ';', '\t']) {
    let count = 0
    let inQuotes = false
    for (const ch of firstLine) {
      if (ch === '"') inQuotes = !inQuotes
      else if (ch === candidate && !inQuotes) count += 1
    }
    if (count > bestCount) {
      best = candidate
      bestCount = count
    }
  }
  return best
}

/**
 * Splits CSV text into rows of cells. Quoted fields may contain the
 * delimiter, doubled quotes and newlines. An unterminated quote is a
 * malformed file, reported rather than guessed at.
 */
export function parseCsvText(text: string): string[][] {
  const body = text.replace(/^\uFEFF/, '')
  const delimiter = sniffDelimiter(body)

  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let inQuotes = false
  let quotedCell = false

  const endCell = () => {
    if (cell.length > MAX_CELL_LENGTH) {
      throw new WorkbookError('A cell in that CSV is unreasonably long. Check the file and try again.')
    }
    row.push(quotedCell ? cell : cell.trim())
    cell = ''
    quotedCell = false
  }
  const endRow = () => {
    endCell()
    if (row.length > MAX_COLUMNS) {
      throw new WorkbookError(`That CSV has more than ${MAX_COLUMNS} columns. Keep only the lead columns and try again.`)
    }
    rows.push(row)
    row = []
  }

  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i] as string
    if (inQuotes) {
      if (ch === '"') {
        if (body[i + 1] === '"') {
          cell += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        cell += ch
      }
      continue
    }
    if (ch === '"' && cell.trim() === '') {
      inQuotes = true
      quotedCell = true
      cell = ''
    } else if (ch === delimiter) {
      endCell()
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && body[i + 1] === '\n') i += 1
      endRow()
    } else {
      cell += ch
    }
  }
  if (inQuotes) {
    throw new WorkbookError(
      'That CSV could not be read: a quoted field is never closed. Re-export it and try again.',
    )
  }
  // A trailing newline already closed the last row; only flush a partial one.
  if (cell !== '' || row.length > 0) endRow()

  return rows
}

/**
 * Parses a CSV file as a single worksheet named "CSV", with the same
 * header/blank-row handling as the workbook reader.
 */
export async function parseCsv(file: File): Promise<ParsedWorksheet[]> {
  assertAcceptableCsv(file)

  let text: string
  try {
    text = await file.text()
  } catch {
    throw new WorkbookError('That CSV could not be read. Re-export it and try again.')
  }
  if (text.includes('\u0000')) {
    throw new WorkbookError(
      'That file does not look like a CSV. Make sure it is a genuine text CSV — renaming another format to .csv does not convert it.',
    )
  }

  const grid = parseCsvText(text)
  const indexed = grid
    .map((cells, rowIndex) => ({ cells, rowIndex }))
    .filter((entry) => entry.cells.some((cell) => cell.trim() !== ''))
  if (indexed.length === 0) {
    throw new WorkbookError('That CSV contains no data. Add lead rows and upload it again.')
  }

  const headerEntry = indexed[0] as { cells: string[]; rowIndex: number }
  const headers = headerEntry.cells.map((h) => h.trim())
  if (headers.every((h) => h === '')) {
    throw new WorkbookError('That CSV needs a header row naming its columns, e.g. Email, First Name, Company.')
  }

  const dataEntries = indexed.slice(1)
  if (dataEntries.length === 0) {
    throw new WorkbookError('That CSV has a header row but no lead rows. Add leads and upload it again.')
  }
  if (dataEntries.length > MAX_IMPORT_ROWS) {
    throw new WorkbookError(
      `That CSV has ${dataEntries.length} data rows, over the ${MAX_IMPORT_ROWS}-row limit. Split it into smaller files.`,
    )
  }

  return [{
    name: 'CSV',
    headers,
    rows: dataEntries.map((entry) => entry.cells),
    rowIndexes: dataEntries.map((entry) => entry.rowIndex),
    formulaCells: new Set<string>(),
  }]
}
