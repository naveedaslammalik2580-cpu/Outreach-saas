/**
 * Reads an Excel Open XML (.xlsx) workbook in the browser.
 *
 * Two passes over the same file, for two different reasons:
 *
 *  1. `read-excel-file` gives us cell *values*. It is a focused read-only
 *     parser: no formula engine, no macros, no network.
 *  2. `readWorkbookFormulas` reads the worksheet XML directly to see which
 *     cells carry an `<f>` element. The value parser cannot tell us this — a
 *     formula with a cached result arrives as an ordinary string — and that
 *     metadata is what lets us reject formula-backed required fields.
 *
 * The second pass also bounds archive expansion, so a small file cannot inflate
 * past the configured limits.
 *
 * All failure modes are converted into a single `WorkbookError` carrying a
 * message that is safe and useful to show a user.
 */
import readXlsxFile from 'read-excel-file/browser'
import {
  MAX_IMPORT_CELL_CHARS,
  MAX_IMPORT_COLUMNS,
  MAX_IMPORT_ROWS,
  MAX_IMPORT_SHEET_ROWS,
  MAX_IMPORT_SHEETS,
  MAX_WORKBOOK_BYTES,
  MAX_WORKBOOK_LABEL,
  REJECTED_EXTENSIONS,
  XLSX_EXTENSION,
} from '@/lib/workflow/constants'
import { cellToText } from './normalize'
import { formulaKey, readWorkbookFormulas } from './formulaCells'
import { ZipError, ZipLimitError } from './zip'

export class WorkbookError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WorkbookError'
  }
}

export interface ParsedWorksheet {
  /** Worksheet name as written in the workbook. */
  name: string
  /** First non-empty row, treated as headers. */
  headers: string[]
  /** Data rows, header row excluded, as display-safe text. */
  rows: string[][]
  /**
   * Zero-based worksheet row index for each entry in `rows`, so formula
   * coordinates stay aligned after blank rows are dropped.
   */
  rowIndexes: number[]
  /** "row:col" keys (both zero-based, worksheet coordinates) holding formulas. */
  formulaCells: Set<string>
}

/** Rejects by extension and size before any bytes are parsed. */
function assertAcceptableFile(file: File): void {
  const lower = file.name.toLowerCase()

  for (const [ext, reason] of Object.entries(REJECTED_EXTENSIONS)) {
    if (lower.endsWith(ext)) throw new WorkbookError(reason)
  }

  if (!lower.endsWith(XLSX_EXTENSION)) {
    throw new WorkbookError(
      `Only Excel workbooks (${XLSX_EXTENSION}) are supported. Save your file as “Excel Workbook (.xlsx)” and try again.`,
    )
  }

  if (file.size === 0) {
    throw new WorkbookError('That file is empty. Upload a workbook that contains lead rows.')
  }

  if (file.size > MAX_WORKBOOK_BYTES) {
    throw new WorkbookError(
      `That workbook is larger than the ${MAX_WORKBOOK_LABEL} limit. Split it into smaller files and import them one at a time.`,
    )
  }
}

/** Maps parser failures onto messages a user can act on. */
function toWorkbookError(error: unknown): WorkbookError {
  if (error instanceof WorkbookError) return error

  // Limit violations are a deliberate refusal; surface them verbatim.
  if (error instanceof ZipLimitError) return new WorkbookError(error.message)

  // A structural ZIP failure means this simply is not a workbook. Say that,
  // rather than leaking archive internals at the user.
  if (error instanceof ZipError) {
    return new WorkbookError(
      'This file could not be read as an Excel workbook. Make sure it is a genuine, unprotected .xlsx file — renaming another format to .xlsx does not convert it.',
    )
  }

  const code =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code: unknown }).code)
      : ''

  switch (code) {
    case 'XLS_FILE_NOT_SUPPORTED':
      return new WorkbookError(REJECTED_EXTENSIONS['.xls'] as string)
    case 'INVALID_ZIP':
    case 'FILE_NOT_SUPPORTED':
      return new WorkbookError(
        'This file could not be read as an Excel workbook. Password-protected, encrypted and corrupted files are not supported — remove protection, re-save as .xlsx and try again.',
      )
    case 'NO_DATA':
      return new WorkbookError('That workbook contains no data. Add lead rows and upload it again.')
    default:
      return new WorkbookError(
        'This workbook could not be read. Make sure it is a valid, unprotected .xlsx file created by Excel, Google Sheets or LibreOffice Calc.',
      )
  }
}

/** True when a row has no meaningful content in any cell. */
function isBlankRow(cells: string[]): boolean {
  return cells.every((cell) => cell === '')
}

/**
 * Reads every worksheet that contains data. The caller picks one when the
 * workbook holds more than a single usable sheet.
 */
export async function parseWorkbook(file: File): Promise<ParsedWorksheet[]> {
  assertAcceptableFile(file)

  // Structural pass first: it enforces the archive limits, so a bomb is
  // refused before the value parser is handed the file at all.
  // Fail closed: a workbook the structural reader cannot make sense of is
  // refused, not handed to the value parser without archive limits or
  // formula detection (finding 53).
  let formulaMap: Map<string, Set<string>>
  try {
    formulaMap = (await readWorkbookFormulas(file)).byWorksheet
  } catch (error) {
    throw toWorkbookError(error)
  }

  let sheets: Array<{ sheet: string; data: unknown[][] }>
  try {
    sheets = (await readXlsxFile(file)) as unknown as Array<{
      sheet: string
      data: unknown[][]
    }>
  } catch (error) {
    throw toWorkbookError(error)
  }

  if (sheets.length > MAX_IMPORT_SHEETS) {
    throw new WorkbookError(
      `That workbook has ${sheets.length} worksheets, over the ${MAX_IMPORT_SHEETS}-sheet limit. Remove the extra sheets and upload it again.`,
    )
  }

  const parsed: ParsedWorksheet[] = []

  for (const sheet of sheets) {
    const rawRows = sheet.data ?? []
    if (rawRows.length > MAX_IMPORT_SHEET_ROWS) {
      throw new WorkbookError(
        `“${sheet.sheet}” has ${rawRows.length} rows, over the ${MAX_IMPORT_SHEET_ROWS}-row scan limit. Split it into smaller workbooks.`,
      )
    }
    const grid = rawRows.map((row) => {
      const texts = row.map((cell) => cellToText(cell))
      // Count columns up to the last non-empty cell: a styled-but-empty
      // trailing range must not false-reject an otherwise small workbook.
      let width = texts.length
      while (width > 0 && texts[width - 1] === '') width -= 1
      if (width > MAX_IMPORT_COLUMNS) {
        throw new WorkbookError(
          `“${sheet.sheet}” has a row with ${width} columns, over the ${MAX_IMPORT_COLUMNS}-column limit. Remove the extra columns and upload it again.`,
        )
      }
      for (const text of texts) {
        if (text.length > MAX_IMPORT_CELL_CHARS) {
          throw new WorkbookError(
            `“${sheet.sheet}” contains a cell longer than ${MAX_IMPORT_CELL_CHARS} characters. Shorten it and upload the workbook again.`,
          )
        }
      }
      return texts
    })

    // Keep worksheet coordinates while dropping blank rows.
    const indexed = grid
      .map((cells, rowIndex) => ({ cells, rowIndex }))
      .filter((entry) => !isBlankRow(entry.cells))
    if (indexed.length === 0) continue

    const headerEntry = indexed[0]
    if (!headerEntry) continue
    const headers = headerEntry.cells.map((h) => h.trim())
    if (headers.every((h) => h === '')) continue

    const dataEntries = indexed.slice(1)
    if (dataEntries.length === 0) continue

    parsed.push({
      name: sheet.sheet,
      headers,
      rows: dataEntries.map((entry) => entry.cells),
      rowIndexes: dataEntries.map((entry) => entry.rowIndex),
      formulaCells: formulaMap.get(sheet.sheet) ?? new Set<string>(),
    })
  }

  if (parsed.length === 0) {
    throw new WorkbookError(
      'No usable worksheet was found. The workbook needs a header row and at least one lead row.',
    )
  }

  const oversized = parsed.find((sheet) => sheet.rows.length > MAX_IMPORT_ROWS)
  if (oversized && parsed.length === 1) {
    throw new WorkbookError(
      `“${oversized.name}” has ${oversized.rows.length} data rows, over the ${MAX_IMPORT_ROWS}-row limit. Split it into smaller workbooks.`,
    )
  }

  return parsed
}

/** Checked again after worksheet selection, since limits are per worksheet. */
export function assertRowLimit(sheet: ParsedWorksheet): void {
  if (sheet.rows.length > MAX_IMPORT_ROWS) {
    throw new WorkbookError(
      `“${sheet.name}” has ${sheet.rows.length} data rows, over the ${MAX_IMPORT_ROWS}-row limit. Split it into smaller workbooks.`,
    )
  }
}

/** True when the given data row's cell at `columnIndex` holds a formula. */
export function isFormulaCell(
  sheet: ParsedWorksheet,
  dataRowIndex: number,
  columnIndex: number,
): boolean {
  const worksheetRow = sheet.rowIndexes[dataRowIndex]
  if (worksheetRow === undefined) return false
  return sheet.formulaCells.has(formulaKey(worksheetRow, columnIndex))
}
