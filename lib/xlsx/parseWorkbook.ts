/**
 * Reads an Excel Open XML (.xlsx) workbook in the browser.
 *
 * Wraps `read-excel-file`, a focused read-only XLSX parser. It never evaluates
 * formulas, never executes macros, and does no network I/O — the file is read
 * from the user's `File` object entirely in the page.
 *
 * All failure modes are converted into a single `WorkbookError` carrying a
 * message that is safe and useful to show a user.
 */
import readXlsxFile from 'read-excel-file/browser'
import {
  MAX_IMPORT_ROWS,
  MAX_WORKBOOK_BYTES,
  MAX_WORKBOOK_LABEL,
  REJECTED_EXTENSIONS,
  XLSX_EXTENSION,
} from '@/lib/workflow/constants'
import { cellToText } from './normalize'

export class WorkbookError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WorkbookError'
  }
}

export interface ParsedWorksheet {
  /** Worksheet name as written in the workbook. */
  name: string
  /** First row treated as headers. */
  headers: string[]
  /** Data rows, header row excluded, as display-safe text. */
  rows: string[][]
}

/** Rejects by extension before any bytes are parsed. */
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

  let sheets: Array<{ sheet: string; data: unknown[][] }>
  try {
    sheets = (await readXlsxFile(file)) as unknown as Array<{
      sheet: string
      data: unknown[][]
    }>
  } catch (error) {
    throw toWorkbookError(error)
  }

  const parsed: ParsedWorksheet[] = []

  for (const sheet of sheets) {
    const grid = (sheet.data ?? []).map((row) => row.map((cell) => cellToText(cell)))
    const meaningful = grid.filter((row) => !isBlankRow(row))
    if (meaningful.length === 0) continue

    const [headerRow, ...dataRows] = meaningful
    const headers = (headerRow ?? []).map((h) => h.trim())
    if (headers.every((h) => h === '')) continue

    const rows = dataRows.filter((row) => !isBlankRow(row))
    if (rows.length === 0) continue

    parsed.push({ name: sheet.sheet, headers, rows })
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
