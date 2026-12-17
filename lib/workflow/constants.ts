/**
 * Shared constants for the approval-based outreach workflow.
 *
 * These are referenced by the lead importer and the UI, so limits and
 * thresholds are stated exactly once.
 */

/** Excel Open XML workbooks and CSV files are accepted for lead import. */
export const XLSX_EXTENSION = '.xlsx'
export const CSV_EXTENSION = '.csv'

/** MIME type Excel / Google Sheets / LibreOffice set on a .xlsx export. */
export const XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

/** MIME types browsers and spreadsheet apps set on a .csv export. */
export const CSV_MIME = 'text/csv'

/** Extensions we explicitly reject, with the reason shown to the user. */
export const REJECTED_EXTENSIONS: Record<string, string> = {
  '.xls':
    'The legacy .xls format is not supported. Open it in Excel and use “Save As → Excel Workbook (.xlsx)”.',
  '.xlsm':
    'Macro-enabled workbooks (.xlsm) are not supported. Save a copy as .xlsx without macros.',
  '.xlsb':
    'Binary workbooks (.xlsb) are not supported. Save a copy as .xlsx.',
  '.ods':
    'OpenDocument spreadsheets (.ods) are not supported. Export as .xlsx from LibreOffice Calc.',
  '.numbers':
    'Apple Numbers files are not supported. Export as .xlsx and upload again.',
  '.txt':
    'Plain text files are not supported. Upload an Excel workbook (.xlsx) or a CSV file (.csv).',
}

/** Largest workbook accepted, in bytes. Documented in the upload UI. */
export const MAX_WORKBOOK_BYTES = 5 * 1024 * 1024

/** Human-readable form of {@link MAX_WORKBOOK_BYTES}. */
export const MAX_WORKBOOK_LABEL = '5 MB'

/** Maximum number of data rows (header row excluded) in one import. */
export const MAX_IMPORT_ROWS = 500

/**
 * Multipart request cap for the import preview route: the file limit plus a
 * small allowance for form fields and multipart boundaries. Checked against
 * Content-Length before the body is parsed, so an oversized upload is refused
 * without first being loaded into memory (finding 53). A chunked body with no
 * Content-Length still falls through to the per-file check after parsing;
 * a platform-level body limit remains the backstop for that case.
 */
export const MAX_IMPORT_REQUEST_BYTES = MAX_WORKBOOK_BYTES + 64 * 1024

/** Structural caps for a parsed workbook, comparable across .xlsx and .csv. */
export const MAX_IMPORT_SHEETS = 20
export const MAX_IMPORT_COLUMNS = 64
export const MAX_IMPORT_CELL_CHARS = 5000
/** Rows scanned per sheet before the 500-row import limit is applied. */
export const MAX_IMPORT_SHEET_ROWS = 5000

/**
 * Warmup ramp: the most sends one sender account may make in a workspace
 * day while it is still warming up, whatever its configured `dailyLimit`
 * says. A WARM sender is governed by `dailyLimit` alone.
 *
 * The cap is per sender account, shared by every user sending through it —
 * the mailbox/provider limit it protects does not multiply with the number
 * of members. COLD keeps the historical 10/day so a brand-new sender's
 * first day is unchanged; WARMING doubles-plus it; WARM removes the ramp.
 */
export const WARMUP_DAILY_CAPS = {
  COLD: 10,
  WARMING: 25,
  WARM: Number.POSITIVE_INFINITY,
} as const

export type WarmupStatusName = keyof typeof WARMUP_DAILY_CAPS

/** Ramp cap for a warmup status. Unknown/missing status fails safe to COLD. */
export function warmupDailyCap(status: string | null | undefined): number {
  return status === 'WARMING' || status === 'WARM'
    ? WARMUP_DAILY_CAPS[status]
    : WARMUP_DAILY_CAPS.COLD
}

/**
 * The enforced daily limit for one sender account:
 * `min(configured dailyLimit, warmup ramp)`. A non-positive or non-finite
 * configured limit means no sends at all, never unlimited.
 */
export function effectiveSenderDailyLimit(sender: {
  dailyLimit: number
  warmupStatus?: string | null
}): number {
  const configured = Number.isFinite(sender.dailyLimit)
    ? Math.max(0, Math.floor(sender.dailyLimit))
    : 0
  return Math.min(configured, warmupDailyCap(sender.warmupStatus))
}

/** How many personalization previews the review wizard renders at once. */
export const PERSONALIZATION_PREVIEW_COUNT = 3
