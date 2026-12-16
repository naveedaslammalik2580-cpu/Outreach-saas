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
 * Successful sends from one sender account, by one user, in one workspace day,
 * before the batch pauses and a manual sender change is required.
 *
 * Named so the threshold can be changed in one place later.
 */
export const SENDER_DAILY_SUCCESS_THRESHOLD = 10

/** How many personalization previews the review wizard renders at once. */
export const PERSONALIZATION_PREVIEW_COUNT = 3
