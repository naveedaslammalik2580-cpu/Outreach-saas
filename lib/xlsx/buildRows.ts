/**
 * Turns a mapped worksheet into validated import rows plus a summary.
 *
 * Duplicate detection is intentionally split in two:
 *   - within the uploaded workbook, resolved entirely here;
 *   - against leads already owned by the target user, resolved by the caller
 *     passing in that user's existing normalized emails.
 *
 * Both use the same key the backend will use: workspaceId + ownerId +
 * normalized email. Since one import always targets exactly one owner inside
 * one workspace, comparing normalized emails here is equivalent.
 */
import type {
  ImportField,
  ImportRow,
  ImportSummary,
  RowErrorCode,
} from '@/lib/workflow/types'
import { isFormulaCell, type ParsedWorksheet } from './parseWorkbook'
import { cellToText, guessImportField, safeLinkedInUrl, validateEmailCell } from './normalize'
import { splitLeadName } from '@/lib/names/leadName'

/**
 * Column position -> lead field, or '' to ignore that column.
 *
 * Keyed by index rather than header text on purpose: workbooks routinely repeat
 * a header name, and keying by text would silently fuse those columns together.
 */
export type ColumnMapping = Array<ImportField | ''>

/** Auto-maps headers, never assigning the same field to two columns. */
export function buildInitialMapping(headers: string[]): ColumnMapping {
  const used = new Set<ImportField>()
  return headers.map((header) => {
    const guess = guessImportField(header)
    if (guess && !used.has(guess)) {
      used.add(guess)
      return guess
    }
    return ''
  })
}

/** Column positions currently mapped to a given field. */
export function columnsFor(mapping: ColumnMapping, field: ImportField): number[] {
  const columns: number[] = []
  mapping.forEach((value, index) => {
    if (value === field) columns.push(index)
  })
  return columns
}

export interface BuildRowsInput {
  sheet: ParsedWorksheet
  mapping: ColumnMapping
  /** Normalized emails already owned by the user this import targets. */
  existingOwnerEmails: ReadonlySet<string>
  /**
   * Normalized emails owned by *other* users in the workspace. Produces a
   * non-blocking warning for admins; never blocks and never exposes details.
   */
  otherUserEmails?: ReadonlySet<string>
}

export interface BuildRowsResult {
  rows: ImportRow[]
  summary: ImportSummary
}

function columnIndexes(mapping: ColumnMapping) {
  const indexes: Partial<Record<ImportField, number>> = {}
  mapping.forEach((field, index) => {
    // First mapped column wins, so a stray second mapping cannot shadow it.
    if (field && indexes[field] === undefined) indexes[field] = index
  })
  return indexes
}

export function buildRows({
  sheet,
  mapping,
  existingOwnerEmails,
  otherUserEmails,
}: BuildRowsInput): BuildRowsResult {
  const indexes = columnIndexes(mapping)

  const read = (row: string[], field: ImportField): string => {
    const index = indexes[field]
    return index === undefined ? '' : cellToText(row[index])
  }

  const seenInFile = new Set<string>()
  const rows: ImportRow[] = []

  let valid = 0
  let invalid = 0
  let duplicateInFile = 0
  let duplicateForUser = 0

  sheet.rows.forEach((raw, index) => {
    const emailColumn = indexes.email
    const emailCell = emailColumn === undefined ? '' : (raw[emailColumn] ?? '')

    // Workbook metadata is authoritative: a formula-backed required cell is
    // rejected even when its cached result looks like a valid address. The
    // formula itself is never evaluated.
    const emailIsFormula =
      emailColumn !== undefined && isFormulaCell(sheet, index, emailColumn)

    const { email, errors: emailErrors } = emailIsFormula
      ? { email: '', errors: ['EMAIL_FORMULA'] as RowErrorCode[] }
      : validateEmailCell(emailCell)
    const errors: RowErrorCode[] = [...emailErrors]

    if (errors.length === 0) {
      if (seenInFile.has(email)) {
        errors.push('DUPLICATE_IN_FILE')
      } else {
        seenInFile.add(email)
        // The same user may not own one email twice; other users may.
        if (existingOwnerEmails.has(email)) errors.push('DUPLICATE_FOR_USER')
      }
    }

    const warning =
      errors.length === 0 && otherUserEmails?.has(email)
        ? 'Another user in this workspace already owns this email. Importing is still allowed.'
        : null

    if (errors.includes('DUPLICATE_IN_FILE')) duplicateInFile += 1
    if (errors.includes('DUPLICATE_FOR_USER')) duplicateForUser += 1
    if (errors.length === 0) valid += 1
    else invalid += 1

    // Separate First/Last Name cells win; a full-name column fills them only
    // when both are empty, split as the lead form does.
    const firstName = read(raw, 'firstName')
    const lastName = read(raw, 'lastName')
    const fromFullName = !firstName && !lastName ? splitLeadName(read(raw, 'name')) : null

    rows.push({
      // Real worksheet row (1-based), so numbers still point at the right
      // line when blank rows were skipped.
      rowNumber: (sheet.rowIndexes[index] ?? index + 1) + 1,
      email,
      firstName: fromFullName ? fromFullName.firstName : firstName,
      lastName: fromFullName ? fromFullName.lastName : lastName,
      company: read(raw, 'company'),
      phone: read(raw, 'phone'),
      linkedinUrl: safeLinkedInUrl(read(raw, 'linkedinUrl')),
      notes: read(raw, 'notes'),
      errors,
      warning,
    })
  })

  return {
    rows,
    summary: {
      totalRows: rows.length,
      valid,
      invalid,
      duplicateInFile,
      duplicateForUser,
      // Filled in once the server confirms the import.
      imported: 0,
      skipped: 0,
    },
  }
}

/** Rows that are safe to send to the import endpoint. */
export function importableRows(rows: ImportRow[]): ImportRow[] {
  return rows.filter((row) => row.errors.length === 0)
}
