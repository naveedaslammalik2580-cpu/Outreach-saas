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
import type { ParsedWorksheet } from './parseWorkbook'
import { cellToText, guessImportField, safeLinkedInUrl, validateEmailCell } from './normalize'

/** header text -> lead field, or '' to ignore the column. */
export type ColumnMapping = Record<string, ImportField | ''>

/** Auto-maps headers, never assigning the same field to two columns. */
export function buildInitialMapping(headers: string[]): ColumnMapping {
  const mapping: ColumnMapping = {}
  const used = new Set<ImportField>()
  for (const header of headers) {
    const guess = guessImportField(header)
    if (guess && !used.has(guess)) {
      mapping[header] = guess
      used.add(guess)
    } else {
      mapping[header] = ''
    }
  }
  return mapping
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

function columnIndexes(headers: string[], mapping: ColumnMapping) {
  const indexes: Partial<Record<ImportField, number>> = {}
  headers.forEach((header, index) => {
    const field = mapping[header]
    if (field) indexes[field] = index
  })
  return indexes
}

export function buildRows({
  sheet,
  mapping,
  existingOwnerEmails,
  otherUserEmails,
}: BuildRowsInput): BuildRowsResult {
  const indexes = columnIndexes(sheet.headers, mapping)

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
    const emailCell = indexes.email === undefined ? '' : (raw[indexes.email] ?? '')
    const { email, errors: emailErrors } = validateEmailCell(emailCell)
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

    rows.push({
      // +2: worksheet rows are 1-based and the header occupies row 1.
      rowNumber: index + 2,
      email,
      firstName: read(raw, 'firstName'),
      lastName: read(raw, 'lastName'),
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
