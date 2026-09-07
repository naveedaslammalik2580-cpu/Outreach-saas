/**
 * Header matching and value normalization for XLSX lead import.
 *
 * Pure functions with no I/O, so the rules can be reasoned about (and later
 * reused server-side) independently of the parser.
 *
 * Nothing here evaluates spreadsheet formulas. Values arrive as the plain
 * values stored in the workbook; a required field whose text begins with "="
 * is treated as an un-evaluated formula and reported as an error rather than
 * being computed.
 */
import type { ImportField, RowErrorCode } from '@/lib/workflow/types'

// ── Header matching ─────────────────────────────────────────────────────────

/**
 * Case-insensitive header aliases. Keys are compared after lowercasing and
 * stripping spaces, underscores and hyphens, so "First Name", "first_name"
 * and "FIRSTNAME" all collapse to "firstname".
 */
const HEADER_ALIASES: Record<string, ImportField> = {
  // email
  email: 'email',
  emailaddress: 'email',
  emailaddresses: 'email',
  mail: 'email',
  workemail: 'email',
  e: 'email',

  // first name
  firstname: 'firstName',
  first: 'firstName',
  fname: 'firstName',
  givenname: 'firstName',
  forename: 'firstName',

  // last name
  lastname: 'lastName',
  last: 'lastName',
  lname: 'lastName',
  surname: 'lastName',
  familyname: 'lastName',

  // company
  company: 'company',
  companyname: 'company',
  organisation: 'company',
  organization: 'company',
  org: 'company',
  employer: 'company',
  account: 'company',

  // phone
  phone: 'phone',
  phonenumber: 'phone',
  telephone: 'phone',
  tel: 'phone',
  mobile: 'phone',
  cell: 'phone',

  // linkedin
  linkedin: 'linkedinUrl',
  linkedinurl: 'linkedinUrl',
  linkedinprofile: 'linkedinUrl',
  linkedinlink: 'linkedinUrl',
  li: 'linkedinUrl',

  // notes
  notes: 'notes',
  note: 'notes',
  comment: 'notes',
  comments: 'notes',
  description: 'notes',
  remarks: 'notes',
}

export function normalizeHeader(header: string): string {
  return header.toLowerCase().replace(/[\s_\-.]/g, '')
}

/** Best-guess field for a workbook column header, or '' when unrecognised. */
export function guessImportField(header: string): ImportField | '' {
  return HEADER_ALIASES[normalizeHeader(header)] ?? ''
}

// ── Value normalization ─────────────────────────────────────────────────────

/** Matches every C0/C1 control character without embedding one. */
const CONTROL_CHARS = /\p{Cc}/gu

/**
 * Strips C0/C1 control characters so imported
 * spreadsheet text can never smuggle terminal escapes or line-break tricks into
 * the UI. Values are always rendered as React text, never as HTML.
 */
export function stripControlCharacters(value: string): string {
  return value.replace(CONTROL_CHARS, '')
}

/** Converts an arbitrary parsed cell value into safe display text. */
export function cellToText(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : ''
  if (typeof value === 'string') return stripControlCharacters(value).trim()
  return ''
}

/** True when a cell holds an un-evaluated formula rather than a plain value. */
export function looksLikeFormula(text: string): boolean {
  return text.startsWith('=')
}

export function normalizeEmail(value: string): string {
  return cellToText(value).toLowerCase()
}

/**
 * Deliberately syntax-only. Confirming a mailbox exists needs MX/SMTP checks
 * that belong to the real backend, so this never claims deliverability.
 */
const EMAIL_SYNTAX = /^[^\s@,;]+@[^\s@,;]+\.[a-z]{2,}$/i

export function isValidEmailSyntax(email: string): boolean {
  return email.length <= 254 && EMAIL_SYNTAX.test(email)
}

/** Accepts only http/https URLs, so javascript: and data: can never through. */
export function safeLinkedInUrl(value: string): string {
  const text = cellToText(value)
  if (!text) return ''
  let parsed: URL
  try {
    parsed = new URL(text.includes('://') ? text : `https://${text}`)
  } catch {
    return ''
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return ''
  return parsed.toString()
}

/** Validates one row's email and returns any blocking error codes. */
export function validateEmailCell(raw: string): {
  email: string
  errors: RowErrorCode[]
} {
  const text = cellToText(raw)
  if (looksLikeFormula(text)) return { email: '', errors: ['EMAIL_FORMULA'] }
  const email = text.toLowerCase()
  if (!email) return { email: '', errors: ['EMAIL_MISSING'] }
  if (!isValidEmailSyntax(email)) return { email, errors: ['EMAIL_INVALID'] }
  return { email, errors: [] }
}
