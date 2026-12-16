/**
 * One entry point for lead-import files: .xlsx goes to the workbook reader,
 * .csv to the CSV reader, both returning the same worksheet shape. Used by
 * the browser wizard and re-run on the server, so a file the wizard accepts
 * is judged by exactly the same rules when it is validated for real.
 */
import { CSV_EXTENSION, REJECTED_EXTENSIONS, XLSX_EXTENSION } from '@/lib/workflow/constants'
import { parseCsv } from './parseCsv'
import { parseWorkbook, WorkbookError, type ParsedWorksheet } from './parseWorkbook'

export async function parseImportFile(file: File): Promise<ParsedWorksheet[]> {
  const lower = file.name.toLowerCase()
  for (const [ext, reason] of Object.entries(REJECTED_EXTENSIONS)) {
    if (lower.endsWith(ext)) throw new WorkbookError(reason)
  }
  if (lower.endsWith(CSV_EXTENSION)) return parseCsv(file)
  if (lower.endsWith(XLSX_EXTENSION)) return parseWorkbook(file)
  throw new WorkbookError(
    `Only Excel workbooks (${XLSX_EXTENSION}) and CSV files (${CSV_EXTENSION}) are supported.`,
  )
}
